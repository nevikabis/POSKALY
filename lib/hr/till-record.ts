import "server-only";

import { and, desc, eq, gte, inArray, isNotNull, lte, ne, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { addDays, businessDay, dayEnd, dayStart, isDay } from "@/lib/dates/business-time";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { daysBetween } from "@/lib/hr/hr-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { registerSessionClosings, registerSessions, saleReturns, sales } from "@/lib/pg/schema";

/**
 * An employee's record at the till (docs/HRM_PLAN.md §6.3 W3-A, H26): from
 * their login's work in a period, the drawers they closed and how far off
 * the counts were, the sales they rang up and voided, and the refunds they
 * gave. Someone without a login has no till record.
 *
 * The figures are sales data: they take `sales.view` on top of `hr.view`,
 * and someone kept to some branches sees only those branches' tills.
 */

export const TillRecordQuerySchema = z.object({
  from: z.string().refine(isDay, "Choose a date").optional(),
  to: z.string().refine(isDay, "Choose a date").optional(),
});

/** How far back the record reads when no period is picked. */
const DEFAULT_DAYS = 90;

export interface TillRecordDrawer {
  sessionId: string;
  number: string;
  closedAt: string;
  variance: number;
}

export interface TillRecord {
  /** No login: nothing at the till is theirs. */
  hasLogin: boolean;
  /** The viewer holds `sales.view`; without it only `hasLogin` is answered. */
  allowed: boolean;
  from: string;
  to: string;
  today: string;
  currency: string;
  drawers: { closed: number; short: number; over: number; netVariance: number; shortTotal: number };
  sales: { count: number; voided: number };
  refunds: { count: number; amount: number };
  /** The drawers they closed off the count, latest first (at most 5). */
  offCounts: TillRecordDrawer[];
}

function inBranches(column: AnyPgColumn, branches: readonly string[] | null): SQL | undefined {
  if (branches === null) return undefined;
  if (branches.length === 0) return sql`false`;
  return inArray(column, [...branches]);
}

/** One employee's till record for a period (the last 90 days unless one is picked). */
export async function employeeTillRecord(actor: HrActor, employeeId: string, query: { from?: string; to?: string }, now = new Date()): Promise<TillRecord> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const { currency, timezone } = await accountingContext();
  const today = businessDay(now, timezone);
  const to = query.to ?? today;
  const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (to < from) throw new ValidationError("Pick a period");
  if (daysBetween(from, to).length > 800) throw new ValidationError("Pick a period of at most 800 days");
  const allowed = hrCan(actor, "sales.view");
  const empty: TillRecord = {
    hasLogin: Boolean(employee.userId),
    allowed,
    from,
    to,
    today,
    currency,
    drawers: { closed: 0, short: 0, over: 0, netVariance: 0, shortTotal: 0 },
    sales: { count: 0, voided: 0 },
    refunds: { count: 0, amount: 0 },
    offCounts: [],
  };
  if (!employee.userId || !allowed) return empty;
  const userId = employee.userId;
  const start = dayStart(from, timezone);
  const end = dayEnd(to, timezone);
  const branches = actor.scope.locationIds === null ? null : [...actor.scope.locationIds];

  const closedHere = and(
    eq(registerSessions.closedBy, userId),
    isNotNull(registerSessions.closedAt),
    gte(registerSessions.closedAt, start),
    lte(registerSessions.closedAt, end),
    inBranches(registerSessions.locationId, branches),
  );
  const [drawerTotals, offCounts, saleTotals, voided, refundTotals] = await Promise.all([
    getDb()
      .select({
        closed: sql<number>`count(*)::int`,
        short: sql<number>`count(*) filter (where ${registerSessionClosings.totalVariance} < 0)::int`,
        over: sql<number>`count(*) filter (where ${registerSessionClosings.totalVariance} > 0)::int`,
        net: sql<string>`coalesce(sum(${registerSessionClosings.totalVariance}), 0)`,
        shortTotal: sql<string>`coalesce(sum(${registerSessionClosings.totalVariance}) filter (where ${registerSessionClosings.totalVariance} < 0), 0)`,
      })
      .from(registerSessions)
      .innerJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
      .where(closedHere),
    getDb()
      .select({ sessionId: registerSessions._id, number: registerSessions.number, closedAt: registerSessions.closedAt, variance: registerSessionClosings.totalVariance })
      .from(registerSessions)
      .innerJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
      .where(and(closedHere, ne(registerSessionClosings.totalVariance, 0)))
      .orderBy(desc(registerSessions.closedAt))
      .limit(5),
    getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(sales)
      .where(and(eq(sales.cashierId, userId), gte(sales.soldAt, start), lte(sales.soldAt, end), inBranches(sales.locationId, branches))),
    getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(sales)
      .where(and(eq(sales.voidedBy, userId), isNotNull(sales.voidedAt), gte(sales.voidedAt, start), lte(sales.voidedAt, end), inBranches(sales.locationId, branches))),
    getDb()
      .select({ count: sql<number>`count(*)::int`, amount: sql<string>`coalesce(sum(${saleReturns.refundAmount}), 0)` })
      .from(saleReturns)
      .where(and(eq(saleReturns.cashierId, userId), gte(saleReturns.returnedAt, start), lte(saleReturns.returnedAt, end), inBranches(saleReturns.locationId, branches))),
  ]);
  const q = (value: number | string | null | undefined) => quantizeToCurrency(Number(value ?? 0), currency);
  const drawers = drawerTotals[0];
  return {
    ...empty,
    drawers: { closed: drawers?.closed ?? 0, short: drawers?.short ?? 0, over: drawers?.over ?? 0, netVariance: q(drawers?.net), shortTotal: q(drawers?.shortTotal) },
    sales: { count: saleTotals[0]?.count ?? 0, voided: voided[0]?.count ?? 0 },
    refunds: { count: refundTotals[0]?.count ?? 0, amount: q(refundTotals[0]?.amount) },
    offCounts: offCounts.map((row) => ({ sessionId: row.sessionId, number: row.number, closedAt: row.closedAt!.toISOString(), variance: q(row.variance) })),
  };
}
