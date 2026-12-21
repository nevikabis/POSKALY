import "server-only";

import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { locations, registerSessionClosings, registerSessions, registers, users } from "@/lib/pg/schema";
import { cashOutsideDrawers, type CashOutsideDrawers } from "@/lib/pos/cash-outside-drawers";
import { registerSessionTotals, type RegisterSessionTotals } from "@/lib/pos/register-session";
import { registerSessionsOf, type RegisterSessionRecord } from "@/lib/pos/register-session-record";
import { periodInstants, type ReportClock } from "@/lib/reports/report-context";
import { sessionsOverlapping } from "@/lib/reports/registers/register-sessions";
import { resolveReportPeriod, type ReportPeriod } from "@/lib/reports/report-period";
import { averageSale, foldSaleFactsBy, NO_FACTS, type FactRow } from "@/lib/reports/sales/sale-facts";
import { foldMoneyByCounter, moneyMoves, registerOfMove, sessionRegisters, tenderMoneyOf, type CounterMoney } from "@/lib/reports/sales/sales-by-tender";
import { saleCashierOptions, saleRegisterOptions } from "@/lib/sales/sale-screens";
import { hourRows, previousPeriod, trendRows, trendUnitOf, type TrendRow, type TrendUnit } from "@/lib/pos/sales-history-trend";

/**
 * Till reports (main-app F8, "Sales History"): what each cashier, each
 * register and each branch sold over a period, the money in and out by
 * tender, and the sessions opened in it with how their counts came out.
 *
 * The figures are the reports hub's (lib/reports/sales/sale-facts.ts), kept
 * to what happened at a register (`tillOnly`), so the two never disagree:
 * days are the business timezone's, sales count when rung up (voided ones
 * left out) after discounts and before tax, a return lowers the day it was
 * made, and money counts on the day it moved (a deposit's balance or a
 * receipt at the counter included). Scoped to the viewer's branches.
 */

/** The period from the URL: two business days, else a preset, else today (the hub's rule: an odd value never errors). */
export function parseReportPeriod(
  search: { period?: string | null; from?: string | null; to?: string | null },
  clock: Pick<ReportClock, "today" | "fiscalYearStart">,
): ReportPeriod {
  return resolveReportPeriod(search, clock.today, clock.fiscalYearStart, "today");
}

/** The keys that open Sales History: everyone's figures, or (G14) the viewer's own. */
export const SALES_HISTORY_PERMISSIONS = ["reports.sales", "reports.sales_own"] as const;

/**
 * Whose figures a viewer may see (G14): everyone's with `reports.sales`;
 * with only `reports.sales_own`, their own — their sales, the money they
 * took, the drawers they opened — whatever cashier the URL names.
 */
export function salesHistoryAccess(user: { id: string; permissions: readonly string[] }): { ownCashierId?: string } {
  return hasPermission(user.permissions, "reports.sales") ? {} : { ownCashierId: user.id };
}

/** Drawers listed at most; `sessionsTotal` says how many there were. */
export const POS_REPORT_MAX_SESSIONS = 200;

export interface POSReportRow {
  id: string;
  name: string;
  sales: number;
  /** Units sold, less units returned. */
  items: number;
  /** Sales rung up, after discounts and before tax (net + returns). */
  gross: number;
  /** Value returned in the period (before tax). */
  refunds: number;
  /** Discounts given on these sales, less those given back on returns (before tax). */
  discount: number;
  /** Net sales after returns, before tax. */
  net: number;
  tax: number;
  /** Money in for these sales in the period, less refunds. */
  collected: number;
  /** Sales rung up (before tax and returns), per sale: `averageSale`. */
  average: number;
  /** What the period's sales still owe today. */
  due: number;
}

export interface POSReportSession {
  id: string;
  number: string;
  status: "open" | "closed";
  register: string;
  branch: string;
  openedBy: string;
  openedAt: string;
  closedBy?: string;
  closedAt?: string;
  openingFloat: number;
  salesCount: number;
  expectedCash: number;
  countedCash?: number;
  /** Counted − expected cash: the same tender as the two columns beside it. */
  variance?: number;
  /** The other tenders' variance (card, mobile…), when a count left one. */
  otherVariance?: number;
  /** Cash put in and taken out of the drawer by hand (pay-ins, payouts, drops). */
  cashIn: number;
  cashOut: number;
}

/**
 * The money one cashier or register took and paid back (Sales History G6),
 * counted for whoever took it at the counter it was taken at (G4), not for
 * whoever rang the sale up.
 */
export interface POSReportMoneyRow {
  id: string;
  name: string;
  /** Cash in less cash back out. */
  cash: number;
  /** Every other way of paying, in less back out. */
  other: number;
  collected: number;
  refunded: number;
  net: number;
}

/** The drawers of the period added up, every one of them (not only those listed). */
export interface POSReportSessionTotals {
  closed: number;
  open: number;
  openingFloat: number;
  salesCount: number;
  cashIn: number;
  cashOut: number;
  /** The closed drawers': what cash should have been there, what was counted, and the cash over or short. */
  expectedCash: number;
  countedCash: number;
  variance: number;
}

export interface POSReport {
  currency: string;
  timezone: string;
  /** The business day now: the picker counts its presets from it. */
  today: string;
  period: ReportPeriod;
  totals: Omit<POSReportRow, "id" | "name">;
  byCashier: POSReportRow[];
  byRegister: POSReportRow[];
  byBranch: POSReportRow[];
  byTender: Array<{ method: string; amount: number; count: number; refunded: number; net: number }>;
  moneyByCashier: POSReportMoneyRow[];
  moneyByRegister: POSReportMoneyRow[];
  sessions: POSReportSession[];
  sessionTotals: POSReportSessionTotals;
  /** Drawers open at some time in the period; more than `sessions.length` when the list was cut. */
  sessionsTotal: number;
  /** Shift R1 (G3): till cash taken with no drawer open, which no Z counted. */
  outsideDrawers: CashOutsideDrawers;
  branches: Array<{ id: string; name: string }>;
  /** G10: the branch, register and cashier the report is narrowed to ("" for all), and those the viewer may pick. */
  locationId: string;
  registerId: string;
  cashierId: string;
  registers: Array<{ id: string; name: string }>;
  cashiers: Array<{ id: string; name: string }>;
  /** G14: the viewer sees their own figures only (`reports.sales_own`). */
  ownOnly: boolean;
  /** G11: the period by day (or month), each beside its place in the period before; and by hour of day. */
  trend: { unit: TrendUnit; rows: TrendRow[] };
  byHour: Array<{ hour: number; net: number; sales: number }>;
  /** G11: the same stretch just before the period, narrowed the same way. */
  previous: { from: string; to: string; sales: number; net: number; average: number };
}

function toRow(row: FactRow, name: string, currency: string): POSReportRow {
  const money = (value: number) => quantizeToCurrency(Number(value) || 0, currency);
  return {
    id: row.key == null ? "" : String(row.key),
    name,
    sales: row.sales,
    items: row.qty,
    gross: money(row.net + row.returns),
    refunds: row.returns,
    discount: row.discount,
    net: row.net,
    tax: row.tax,
    collected: row.collected,
    average: averageSale(row, currency),
    due: row.stillDue,
  };
}

const byNet = (a: FactRow, b: FactRow) => b.net - a.net;

/**
 * A closed drawer's variance, split as the screen shows it (Sales History
 * G1): the cash one beside Expected and Counted cash, and what the other
 * tenders left over or short (`totalVariance` is the sum of every tender).
 */
export function sessionVariance(
  closing: Pick<NonNullable<RegisterSessionRecord["closing"]>, "expected" | "counted" | "variance" | "totalVariance"> | undefined,
  currency: string,
): { variance?: number; otherVariance?: number } {
  if (!closing) return {};
  const money = (value: number) => quantizeToCurrency(Number(value) || 0, currency);
  const cash = money(closing.variance?.cash ?? (closing.counted?.cash ?? 0) - (closing.expected?.cash ?? 0));
  const other = money((Number(closing.totalVariance) || 0) - cash);
  return { variance: cash, otherVariance: other === 0 ? undefined : other };
}

function toMoneyRow(row: CounterMoney, name: string, currency: string): POSReportMoneyRow {
  const money = (value: number) => quantizeToCurrency(Number(value) || 0, currency);
  return {
    id: row.key ?? "",
    name,
    cash: money(row.cash),
    other: money(row.other),
    collected: money(row.collected),
    refunded: money(row.refunded),
    net: money(row.collected - row.refunded),
  };
}

type ClosedSessionSums = Omit<POSReportSessionTotals, "closed" | "open"> & { count: number };

/**
 * The drawers added up (G7): the closed ones from their Z (every one in the
 * period, not only the listed 200), the open ones from their live totals.
 * Expected, counted and variance are the closed drawers' alone — an open
 * drawer has no count to set against what it should hold.
 */
export function sessionTotalsOf(
  closed: ClosedSessionSums | undefined,
  live: Array<Pick<RegisterSessionTotals, "salesCount" | "cashIn" | "cashOut">>,
  openSessions: Array<Pick<RegisterSessionRecord, "openingFloat">>,
  currency: string,
): POSReportSessionTotals {
  const money = (value: number) => quantizeToCurrency(Number(value) || 0, currency);
  const sum = (values: number[]) => values.reduce((total, value) => total + (Number(value) || 0), 0);
  return {
    closed: closed?.count ?? 0,
    open: openSessions.length,
    openingFloat: money((closed?.openingFloat ?? 0) + sum(openSessions.map((session) => session.openingFloat))),
    salesCount: (closed?.salesCount ?? 0) + sum(live.map((row) => row.salesCount)),
    cashIn: money((closed?.cashIn ?? 0) + sum(live.map((row) => row.cashIn))),
    cashOut: money((closed?.cashOut ?? 0) + sum(live.map((row) => row.cashOut))),
    expectedCash: money(closed?.expectedCash ?? 0),
    countedCash: money(closed?.countedCash ?? 0),
    variance: money(closed?.variance ?? 0),
  };
}

export async function buildPOSReport(params: {
  scope: LocationScope;
  period: ReportPeriod;
  locationId?: string;
  registerId?: string;
  cashierId?: string;
  /** G14: only this cashier's figures, whatever `cashierId` asks (salesHistoryAccess). */
  ownCashierId?: string;
  clock: Pick<ReportClock, "currency" | "timezone" | "today">;
}): Promise<POSReport> {
  const { clock, period, scope } = params;
  const locationId = String(params.locationId || "").trim();
  if (locationId && (!isValidId(locationId) || !canAccessLocation(scope, locationId))) {
    throw new ValidationError("Choose a branch you may see");
  }
  const db = getDb();
  const registerId = String(params.registerId || "").trim();
  if (registerId) {
    const [register] = isValidId(registerId)
      ? await db.select({ locationId: registers.locationId }).from(registers).where(eq(registers._id, registerId.toLowerCase())).limit(1)
      : [];
    if (!register || !canAccessLocation(scope, String(register.locationId ?? ""))) throw new ValidationError("Choose a register you may see");
  }
  const ownOnly = Boolean(params.ownCashierId);
  const cashierId = String((ownOnly ? params.ownCashierId : params.cashierId) || "").trim();
  if (cashierId && !isValidId(cashierId)) throw new ValidationError("Choose a cashier");
  const window = { period, timezone: clock.timezone, locationId: locationId || null, tillOnly: true, registerId: registerId || null, cashierId: cashierId || null };
  const viewer = { scope };
  const { start, end } = periodInstants(period, clock.timezone);
  // The branches read: the one asked for, else the viewer's (null: every branch).
  const branchIds = locationId ? [locationId.toLowerCase()] : scope.locationIds;
  // Every drawer open at some time in the period (a night shift, one still open), as the hub's Z history;
  // narrowed to a register's drawers, or to those a cashier opened (G10).
  const sessionFilter: SQL = and(
    branchIds ? inArray(registerSessions.locationId, branchIds) : undefined,
    sessionsOverlapping(start, end),
    registerId ? eq(registerSessions.registerId, registerId.toLowerCase()) : undefined,
    cashierId ? eq(registerSessions.openedBy, cashierId.toLowerCase()) : undefined,
  )!;
  // G11: the trend's unit, and the same stretch just before the period (narrowed the same way), read alongside.
  const unit = trendUnitOf(period.from, period.to);
  const before = previousPeriod(period.from, period.to);
  const previousFolds = foldSaleFactsBy({ ...window, period: before }, viewer, ["all", unit], clock.currency);
  /** A closed drawer's cash figure from its Z (`expected`, `counted`, `variance` by tender). */
  const cashOf = (tenders: "expected" | "counted" | "variance") => sql`(${registerSessionClosings[tenders]} ->> 'cash')::numeric`;

  const [folds, { tenders, counters }, sessions, [counted], openSessions, [closedRow], outsideDrawers, registerOptions, cashierOptions] = await Promise.all([
    foldSaleFactsBy(window, viewer, ["staff", "register", "branch", "all", unit, "hour"], clock.currency),
    // One read of the money moves: by tender, and by who took it where. A register or a cashier
    // narrows the money to what was taken there or by them (G4), not to the sales rung up there.
    moneyMoves({ period, timezone: clock.timezone, locationId: locationId || null, tillOnly: true }, viewer).then(async (all) => {
      const registerOfSession = await sessionRegisters(all);
      const moves = all.filter(
        (move) => (!registerId || registerOfMove(move, registerOfSession) === registerId) && (!cashierId || move.userId === cashierId),
      );
      return { tenders: tenderMoneyOf(moves), counters: foldMoneyByCounter(moves, registerOfSession) };
    }),
    db
      .select()
      .from(registerSessions)
      .where(sessionFilter)
      .orderBy(desc(registerSessions.openedAt), desc(registerSessions._id))
      .limit(POS_REPORT_MAX_SESSIONS)
      .then((rows) => registerSessionsOf(rows)),
    db.select({ total: count() }).from(registerSessions).where(sessionFilter),
    // Every open drawer, listed or not: their live totals go into the rows and the totals line.
    db
      .select()
      .from(registerSessions)
      .where(and(sessionFilter, eq(registerSessions.status, "open")))
      .then((rows) => registerSessionsOf(rows)),
    db
      .select({
        count: count(),
        openingFloat: sql<string>`coalesce(sum(${registerSessions.openingFloat}), 0)`,
        salesCount: sql<string>`coalesce(sum(${registerSessionClosings.salesCount}), 0)`,
        cashIn: sql<string>`coalesce(sum(${registerSessionClosings.cashIn}), 0)`,
        cashOut: sql<string>`coalesce(sum(${registerSessionClosings.cashOut}), 0)`,
        expectedCash: sql<string>`coalesce(sum(${cashOf("expected")}), 0)`,
        countedCash: sql<string>`coalesce(sum(${cashOf("counted")}), 0)`,
        variance: sql<string>`coalesce(sum(coalesce(${cashOf("variance")}, ${cashOf("counted")} - ${cashOf("expected")})), 0)`,
      })
      .from(registerSessions)
      .innerJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
      .where(and(sessionFilter, eq(registerSessions.status, "closed"))),
    cashOutsideDrawers({ locationIds: branchIds, registerId: registerId || null, cashierId: cashierId || null, start, end, currency: clock.currency }),
    saleRegisterOptions(scope),
    ownOnly ? Promise.resolve([]) : saleCashierOptions(scope),
  ]);
  const sessionsTotal = counted?.total ?? 0;
  // No closed drawer in the period: nothing to add up from a Z.
  const closedTotals: ClosedSessionSums | undefined =
    closedRow && closedRow.count > 0
      ? {
          count: closedRow.count,
          openingFloat: Number(closedRow.openingFloat),
          salesCount: Number(closedRow.salesCount),
          cashIn: Number(closedRow.cashIn),
          cashOut: Number(closedRow.cashOut),
          expectedCash: Number(closedRow.expectedCash),
          countedCash: Number(closedRow.countedCash),
          variance: Number(closedRow.variance),
        }
      : undefined;
  const openTotals = new Map(
    await Promise.all(openSessions.map(async (session) => [String(session._id), await registerSessionTotals(session)] as const)),
  );

  const ids = (values: unknown[]) => [...new Set(values.filter(Boolean).map((value) => String(value).toLowerCase()))].filter((id) => isValidId(id));
  const userIds = ids([
    ...folds.staff.map((row) => row.key),
    ...counters.byUser.map((row) => row.key),
    ...sessions.flatMap((session) => [session.openedBy, session.closedBy]),
    cashierId,
  ]);
  const registerIds = ids([...folds.register.map((row) => row.key), ...counters.byRegister.map((row) => row.key), ...sessions.map((session) => session.registerId)]);
  const [userRows, registerRows, branchRows] = await Promise.all([
    db.select({ _id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds)),
    db.select({ _id: registers._id, name: registers.name }).from(registers).where(inArray(registers._id, registerIds)),
    db
      .select({ _id: locations._id, name: locations.name })
      .from(locations)
      .where(scope.locationIds ? inArray(locations._id, scope.locationIds) : undefined)
      .orderBy(asc(sql`${locations.name} collate "C"`)),
  ]);
  const userName = (id?: unknown) => {
    const user = userRows.find((row) => String(row._id) === String(id ?? ""));
    return user?.name || user?.email || "";
  };
  const registerName = (id?: unknown) => registerRows.find((row) => String(row._id) === String(id ?? ""))?.name || "";
  const branchName = (id?: unknown) => branchRows.find((row) => String(row._id) === String(id ?? ""))?.name || "";

  const { currency } = clock;
  const { id: _id, name: _name, ...totals } = toRow(folds.all[0] ?? { key: null, ...NO_FACTS }, "", currency);
  const earlier = await previousFolds;
  const earlierTotals = earlier.all[0] ?? { key: null, ...NO_FACTS };
  void _id;
  void _name;

  return {
    currency,
    timezone: clock.timezone,
    today: clock.today,
    period,
    totals,
    byCashier: folds.staff.sort(byNet).map((row) => toRow(row, userName(row.key), currency)),
    byRegister: folds.register.sort(byNet).map((row) => toRow(row, registerName(row.key), currency)),
    byBranch: folds.branch.sort(byNet).map((row) => toRow(row, branchName(row.key), currency)),
    byTender: tenders.map((row) => ({
      method: row.method,
      amount: quantizeToCurrency(row.collected, currency),
      count: row.count,
      refunded: quantizeToCurrency(row.refunded, currency),
      net: quantizeToCurrency(row.collected - row.refunded, currency),
    })),
    moneyByCashier: counters.byUser.map((row) => toMoneyRow(row, userName(row.key), currency)),
    moneyByRegister: counters.byRegister.map((row) => toMoneyRow(row, registerName(row.key), currency)),
    sessionTotals: sessionTotalsOf(closedTotals, [...openTotals.values()], openSessions, currency),
    sessions: sessions.map((session) => {
      const live = openTotals.get(String(session._id));
      return {
        id: String(session._id),
        number: session.number,
        status: session.status,
        register: registerName(session.registerId),
        branch: branchName(session.locationId),
        openedBy: userName(session.openedBy),
        openedAt: new Date(session.openedAt).toISOString(),
        closedBy: session.closedBy ? userName(session.closedBy) : undefined,
        closedAt: session.closedAt ? new Date(session.closedAt).toISOString() : undefined,
        openingFloat: session.openingFloat,
        salesCount: session.closing?.salesCount ?? live?.salesCount ?? 0,
        expectedCash: session.closing?.expected.cash ?? live?.expectedCash ?? session.openingFloat,
        countedCash: session.closing?.counted.cash,
        ...sessionVariance(session.closing, currency),
        cashIn: session.closing?.cashIn ?? live?.cashIn ?? 0,
        cashOut: session.closing?.cashOut ?? live?.cashOut ?? 0,
      };
    }),
    sessionsTotal,
    outsideDrawers,
    branches: branchRows.map((row) => ({ id: String(row._id), name: row.name ?? "" })),
    locationId,
    registerId,
    cashierId,
    registers: registerOptions.map((row) => ({ id: row._id, name: row.name })),
    // An own-only viewer is the one cashier: the list would name colleagues they may not look at.
    cashiers: ownOnly ? [{ id: cashierId, name: userName(cashierId) }] : cashierOptions.map((row) => ({ id: row._id, name: row.name })),
    ownOnly,
    trend: { unit, rows: trendRows(period, unit, folds[unit], earlier[unit]) },
    byHour: hourRows(folds.hour),
    previous: { ...before, sales: earlierTotals.sales, net: earlierTotals.net, average: averageSale(earlierTotals, currency) },
  };
}
