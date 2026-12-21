import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import type { LocationScope } from "@/lib/access/scope";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { creditAvailable } from "@/lib/customers/customer-credit";
import { listTradeTypes, tradeTypeLabel, tradeTypeOf, tradeTypesOn, TRADE_TYPES_OFF_MESSAGE, type TradeTypeTermsView } from "@/lib/customers/trade-types";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { openProjectCount, projectsOn } from "@/lib/projects/projects";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { floorPolicyOfCustomer } from "./trade-floor-policy";

/**
 * BT Wave 2 Lane HP2 (D-750; 08-hardware.md "Contractor, Builder, Engineer", 10-auto-parts.md "Garage/Fleet/Taxi/Insurance"):
 * the reads and the one bulk write that put D-774's trade type to work.
 *
 * - `tillTradeView`: what the till shows on a chosen customer: the trade and its terms, the floor policy, the credit the
 *   customer has left (their own limit; the trade's when they were given it), and their open projects (hardware).
 * - `applyTradeTerms`: a trade's credit limit and payment terms written on its customers that still have none of their own
 *   (limit 0, terms 0); a limit set by hand is never lowered or raised. Audited as one BULK_ACTION row.
 * - `salesByTradeType`: the sales report by trade type over business days (sales, totals, returns, net, what is owed),
 *   the customers without a trade in one row, walk-in sales in another.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (value: number) => Math.round(value * 100) / 100;

export interface TillTradeView {
  customerId: string;
  tradeType: string | null;
  label: string | null;
  terms: TradeTypeTermsView | null;
  floorPolicy: "ask" | "allow";
  credit: { limit: number; due: number; available: number; paymentTermsDays: number };
  /** Null while customer projects are off. */
  openProjects: number | null;
}

export async function tillTradeView(customerId: string): Promise<TillTradeView> {
  const trade = await tradeTypeOf(customerId);
  const [row] = await db
    .select({ creditLimit: customers.creditLimit, due: customers.balanceDue, paymentTermsDays: customers.paymentTermsDays })
    .from(customers)
    .where(eq(customers._id, trade.customerId))
    .limit(1);
  if (!row) throw new NotFoundError("Customer not found");
  const standing = { creditLimit: Number(row.creditLimit), due: Number(row.due) };
  const [policy, projects] = await Promise.all([floorPolicyOfCustomer(trade.customerId), projectsOn().then((on) => (on ? openProjectCount(trade.customerId) : null))]);
  return {
    customerId: trade.customerId,
    tradeType: trade.tradeType,
    label: trade.label,
    terms: trade.terms,
    floorPolicy: policy.policy,
    credit: { limit: standing.creditLimit, due: standing.due, available: creditAvailable(standing), paymentTermsDays: Number(row.paymentTermsDays ?? 0) },
    openProjects: projects,
  };
}

/** Writes a trade's credit limit and payment terms on its customers that have none of their own; how many changed. */
export async function applyTradeTerms(tradeType: string, actor: { audit: AuditContext }): Promise<{ tradeType: string; creditLimitSet: number; paymentTermsSet: number }> {
  if (!(await tradeTypesOn())) throw new ValidationError(TRADE_TYPES_OFF_MESSAGE);
  const key = String(tradeType ?? "").trim().toLowerCase();
  const terms = (await listTradeTypes()).terms.find((each) => each.tradeType === key);
  if (!terms) throw new ValidationError({ tradeType: ["This trade type has no terms yet"] });
  return withTransaction("tradeTerms.apply", async (tx) => {
    let creditLimitSet = 0;
    let paymentTermsSet = 0;
    const now = new Date();
    if (terms.creditLimit !== null && terms.creditLimit > 0) {
      const changed = await tx
        .update(customers)
        .set({ creditLimit: Number(terms.creditLimit.toFixed(4)), updatedAt: now })
        .where(and(eq(customers.tradeType, key), eq(customers.creditLimit, 0), eq(customers.isActive, true)))
        .returning({ id: customers._id });
      creditLimitSet = changed.length;
    }
    if (terms.paymentTermsDays !== null && terms.paymentTermsDays > 0) {
      const changed = await tx
        .update(customers)
        .set({ paymentTermsDays: terms.paymentTermsDays, updatedAt: now })
        .where(and(eq(customers.tradeType, key), eq(customers.paymentTermsDays, 0), eq(customers.isActive, true)))
        .returning({ id: customers._id });
      paymentTermsSet = changed.length;
    }
    await audit(
      actor.audit,
      {
        action: "BULK_ACTION",
        resource: "customer",
        resourceName: tradeTypeLabel(key),
        changes: { summary: `Applied the ${tradeTypeLabel(key)} terms: credit limit on ${creditLimitSet}, payment terms on ${paymentTermsSet} customers`, after: { creditLimit: terms.creditLimit, paymentTermsDays: terms.paymentTermsDays } },
      },
      { tx },
    );
    return { tradeType: key, creditLimitSet, paymentTermsSet };
  });
}

export interface TradeSalesRow {
  /** A trade key; `none` for named customers without a trade; `walk_in` for sales without a customer. */
  tradeType: string;
  label: string;
  customers: number;
  sales: number;
  total: number;
  returned: number;
  net: number;
  due: number;
}

/** The sales report by trade type between two business days (voided sales left out), within the viewer's branches. */
export async function salesByTradeType(query: { fromDay: string; toDay: string; locationId?: string | null }, viewer: { scope: LocationScope }): Promise<{ fromDay: string; toDay: string; rows: TradeSalesRow[] }> {
  if (!DAY.test(query.fromDay) || !DAY.test(query.toDay) || query.toDay < query.fromDay) throw new ValidationError({ toDay: ["From a day to the same day or a later one"] });
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const where: SQL[] = [sql`${sales.status} <> 'voided'`, sql`(${sales.soldAt} at time zone ${timeZone})::date between ${query.fromDay}::date and ${query.toDay}::date`];
  if (query.locationId) {
    if (!isValidId(query.locationId)) return { fromDay: query.fromDay, toDay: query.toDay, rows: [] };
    where.push(eq(sales.locationId, query.locationId.toLowerCase()));
  }
  if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return { fromDay: query.fromDay, toDay: query.toDay, rows: [] };
    where.push(inArray(sales.locationId, [...viewer.scope.locationIds]));
  }
  const bucket = sql<string>`case when ${sales.customerId} is null then 'walk_in' else coalesce(${customers.tradeType}, 'none') end`;
  const rows = await db
    .select({
      bucket,
      customers: sql<number>`count(distinct ${sales.customerId})::int`,
      sales: sql<number>`count(*)::int`,
      total: sql<string>`coalesce(sum(${sales.total}), 0)`,
      returned: sql<string>`coalesce(sum(${sales.returnedTotal}), 0)`,
      due: sql<string>`coalesce(sum(${sales.due}), 0)`,
    })
    .from(sales)
    .leftJoin(customers, eq(customers._id, sales.customerId))
    .where(and(...where))
    .groupBy(bucket);
  const labelOf = (key: string) => (key === "walk_in" ? "Walk-in" : key === "none" ? "No trade type" : tradeTypeLabel(key));
  const out = rows.map((row) => {
    const total = round2(Number(row.total));
    const returned = round2(Number(row.returned));
    return { tradeType: String(row.bucket), label: labelOf(String(row.bucket)), customers: Number(row.customers), sales: Number(row.sales), total, returned, net: round2(total - returned), due: round2(Number(row.due)) };
  });
  // The trades first (by net, largest first), then the customers without one, then walk-ins.
  const rank = (key: string) => (key === "walk_in" ? 2 : key === "none" ? 1 : 0);
  out.sort((a, b) => rank(a.tradeType) - rank(b.tradeType) || b.net - a.net || a.tradeType.localeCompare(b.tradeType));
  return { fromDay: query.fromDay, toDay: query.toDay, rows: out };
}

/** The trade keys the shop's customers hold now (for the report's and the project list's filters). */
export async function tradeTypesInUse(): Promise<string[]> {
  const rows = await db.selectDistinct({ tradeType: customers.tradeType }).from(customers).where(isNotNull(customers.tradeType));
  return rows.map((row) => String(row.tradeType)).sort();
}
