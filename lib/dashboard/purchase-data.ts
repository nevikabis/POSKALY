import "server-only";

import { cache } from "react";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { dayStartOf, monthToDate } from "@/lib/dashboard/role-dates";
import { quantizeToCurrency } from "@/lib/intl/money";
import { payablesAging } from "@/lib/payables/statements";
import { db } from "@/lib/pg/client";
import { purchaseOrders } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { supplierNames } from "@/lib/reports/report-names";
import { purchaseSums } from "@/lib/reports/purchasing/purchases-by-supplier";

/**
 * The buyer's dashboard (role dashboards R3): the orders out and late, what
 * came in this month and from whom, and what the business owes its
 * suppliers. Received money is the purchases report's own sum
 * (purchases-by-supplier), reversals taken off; what is owed is the payables
 * statement's.
 */

const OPEN_STATUSES: Array<"sent" | "partially_received" | "draft"> = ["sent", "partially_received"];

/** This month's deliveries per supplier, shared by the figures and the top suppliers. */
const receivedThisMonth = cache(async ({ viewer, clock, locationId }: DashboardScope) => {
  const { start, end } = periodInstants(monthToDate(clock.today), clock.timezone);
  return (await purchaseSums((column) => branchCondition(viewer.scope, locationId, column), start, end)).received;
});

export interface PurchaseFigures {
  /** Sent and partly received orders; `drafts` not sent yet. */
  open: number;
  drafts: number;
  /** Open orders past their expected date. */
  late: number;
  received: number;
  deliveries: number;
  /** What the business owes its suppliers (net of advances and credits), and how much of it is past due; null without `suppliers.view_balance`. */
  owed: { net: number; overdue: number } | null;
}

export async function purchaseFigures(scope: DashboardScope): Promise<PurchaseFigures> {
  const { viewer, clock, locationId } = scope;
  const branch = branchCondition(viewer.scope, locationId, purchaseOrders.locationId);
  const open = and(inArray(purchaseOrders.status, OPEN_STATUSES), branch);
  const [openCount, drafts, late, received, owed] = await Promise.all([
    db.$count(purchaseOrders, open),
    db.$count(purchaseOrders, and(eq(purchaseOrders.status, "draft"), branch)),
    db.$count(purchaseOrders, and(open, lt(purchaseOrders.expectedDate, dayStartOf(clock)))),
    receivedThisMonth(scope),
    hasPermission(viewer.permissions, "suppliers.view_balance") ? payablesAging(viewer, { locationId }) : Promise.resolve(null),
  ]);
  return {
    open: openCount,
    drafts,
    late,
    received: quantizeToCurrency(
      received.reduce((sum, row) => sum + row.amount, 0),
      clock.currency,
    ),
    deliveries: received.reduce((sum, row) => sum + row.count, 0),
    owed: owed ? { net: owed.totals.net, overdue: quantizeToCurrency(owed.totals.aging.total - owed.totals.aging.current, clock.currency) } : null,
  };
}

export interface OpenOrderRow {
  id: string;
  number: string;
  supplier: string;
  status: string;
  expectedDate: string | null;
  total: number;
  late: boolean;
}

/** R3: the orders out, late ones first, then by when they are due, drafts last. */
export async function openOrders({ viewer, clock, locationId }: DashboardScope, limit = 6): Promise<{ rows: OpenOrderRow[]; total: number }> {
  const filter = and(inArray(purchaseOrders.status, ["draft" as const, ...OPEN_STATUSES]), branchCondition(viewer.scope, locationId, purchaseOrders.locationId));
  const [docs, total] = await Promise.all([
    db
      .select({
        _id: purchaseOrders._id,
        number: purchaseOrders.number,
        supplierName: purchaseOrders.supplierName,
        status: purchaseOrders.status,
        expectedDate: purchaseOrders.expectedDate,
        total: purchaseOrders.total,
      })
      .from(purchaseOrders)
      .where(filter)
      .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders._id))
      .limit(100),
    db.$count(purchaseOrders, filter),
  ]);
  const todayStart = dayStartOf(clock).getTime();
  const rows = docs.map((doc) => {
    const expected = doc.expectedDate ? new Date(doc.expectedDate) : null;
    return {
      id: String(doc._id),
      number: doc.number,
      supplier: doc.supplierName ?? "",
      status: doc.status,
      expectedDate: expected ? expected.toISOString() : null,
      total: doc.total,
      late: doc.status !== "draft" && expected !== null && expected.getTime() < todayStart,
    };
  });
  const rank = (row: OpenOrderRow) => (row.late ? 0 : row.status === "draft" ? 2 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (a.expectedDate ?? "9999").localeCompare(b.expectedDate ?? "9999"));
  return { rows: rows.slice(0, limit), total };
}

/** R3: who delivered the most this month, by value received. */
export async function topSuppliers(scope: DashboardScope, limit = 5): Promise<Array<{ id: string; name: string; amount: number; deliveries: number }>> {
  const received = (await receivedThisMonth(scope)).filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, limit);
  const names = await supplierNames(received.map((row) => row._id));
  return received.map((row) => ({
    id: String(row._id),
    name: names.get(String(row._id)) ?? "",
    amount: quantizeToCurrency(row.amount, scope.clock.currency),
    deliveries: row.count,
  }));
}
