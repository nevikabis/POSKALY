import "server-only";

import { cache } from "react";
import { and, asc, eq, gt, lt, ne, sql } from "drizzle-orm";
import { addDays, addMonths, businessDay, dayStart } from "@/lib/dates/business-time";
import type { DashboardDays } from "@/lib/dates/dashboard-period";
import { quantizeToCurrency } from "@/lib/intl/money";
import { countLowStock } from "@/lib/inventory/low-stock-list";
import { comparisonWindow, type ComparisonWindow } from "@/lib/dashboard/overview-shape";
import { productThumbs } from "@/lib/dashboard/product-thumbs";
import { db } from "@/lib/pg/client";
import { registers, registerSessions, sales } from "@/lib/pg/schema";
import { categoryNames } from "@/lib/reports/report-names";
import { branchCondition, type ReportClock, type ReportViewer } from "@/lib/reports/report-context";
import { daysInPeriod } from "@/lib/reports/report-period";
import { averageSale, collectedOf, foldSaleFactsBy, marginOf, NO_FACTS, type FactRow, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";
import { hasPermission } from "@/lib/access/permissions";
import { profitAndLoss } from "@/lib/accounting/statements/statements";

/**
 * The dashboard's figures (PLAN §2.1, memory `admin-dashboard-data-architecture`):
 * each section owns its query and streams in on its own, rendered on the
 * server, never cached — a sale rung up a second ago is on the next load.
 *
 * Sales come from the reports' one aggregation (lib/reports/sales/sale-facts.ts),
 * over the period the page picked (`?period=` or `?from=&to=`, today by
 * default): the totals, the chart and the best sellers each fold once per
 * render through React's request cache. Money is collected money (value
 * less what is still due). A period is measured against the window
 * `comparisonWindow` picks (D2 of admin dashboard v2): one day against the
 * same weekday a week before, today up to the same time; longer periods
 * against as many days just before. Open registers, low stock and dues are
 * how things stand now, whatever the period. "Today" is the business
 * timezone's day. Nothing here reads a balance cache.
 */

export interface DashboardScope {
  viewer: ReportViewer;
  clock: ReportClock;
  locationId: string | null;
  /** The days the sales figures cover; today when left out. */
  period?: DashboardDays;
}

/** One bucket of the chart: an hour ("0"–"23"), a day or a month ("2026-10"). */
export interface DashboardPoint {
  key: string;
  sales: number;
  collected: number;
  net: number;
  customers: number;
  returns: number;
}

export type DashboardBucket = "hour" | "day" | "month";

export interface DashboardTotals {
  collected: number;
  due: number;
  net: number;
  sales: number;
  customers: number;
  returns: number;
  /** Units sold, less those returned. */
  qty: number;
  /** The average sale, after discounts and before tax (Sales History G3). */
  avgBasket: number;
  /** Null when no sale in the period had a known cost. */
  margin: number | null;
  marginPercent: number | null;
  coverage: number | null;
  /** The same figures over the comparison window; none for all time. */
  previous: { collected: number; net: number; sales: number; customers: number; returns: number; avgBasket: number; marginPercent: number | null } | null;
  /** What `previous` covers: the same weekday a week before, or as many days just before. */
  basis: ComparisonWindow["basis"] | null;
}

/** A period up to this many days is drawn a bar per day; a longer one a bar per month. */
const DAILY_BARS_UP_TO = 62;

/**
 * The period's days; all time starts on the day of the first sale in the
 * branches shown (today when there is none). Keyed on the page's one scope;
 * the till's own figures (lib/dashboard/till-data.ts) read it too.
 */
export const periodOf = cache(async ({ viewer, clock, locationId, period }: DashboardScope): Promise<{ from: string; to: string; all: boolean }> => {
  if (!period) return { from: clock.today, to: clock.today, all: false };
  if (period.from && period.to) return { from: period.from, to: period.to, all: false };
  const [first] = await db
    .select({ soldAt: sales.soldAt })
    .from(sales)
    .where(and(branchCondition(viewer.scope, locationId, sales.locationId), ne(sales.status, "voided")))
    .orderBy(asc(sales.soldAt))
    .limit(1);
  const from = first?.soldAt ? businessDay(first.soldAt, clock.timezone) : clock.today;
  return { from: from < clock.today ? from : clock.today, to: clock.today, all: true };
});

export function bucketOf(from: string, to: string): DashboardBucket {
  const days = daysInPeriod(from, to);
  return days <= 1 ? "hour" : days <= DAILY_BARS_UP_TO ? "day" : "month";
}

/** The period's comparison window, from the page's one scope. */
export const comparisonOf = cache(async (scope: DashboardScope) => comparisonWindow(await periodOf(scope), scope.clock));

const windowOf = (scope: DashboardScope, period: { from: string; to: string }, until?: Date): SaleFactWindow => ({
  period,
  timezone: scope.clock.timezone,
  locationId: scope.locationId,
  ...(until ? { until } : {}),
});

/** Every bucket from `from` to `to`, oldest first, a quiet one as zeros. */
export function bucketPoints(bucket: DashboardBucket, from: string, to: string, rows: readonly FactRow[], currency: string): DashboardPoint[] {
  const byKey = new Map(rows.map((row) => [String(row.key), row]));
  const keys: string[] = [];
  if (bucket === "hour") for (let hour = 0; hour < 24; hour += 1) keys.push(String(hour));
  else if (bucket === "day") for (let day = from; day <= to; day = addDays(day, 1)) keys.push(day);
  else for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = addMonths(month, 1)) keys.push(month);
  return keys.map((key) => {
    const row = byKey.get(key);
    return {
      key,
      sales: row?.sales ?? 0,
      collected: row ? collectedOf(row, currency) : 0,
      net: row?.net ?? 0,
      customers: row?.customers ?? 0,
      returns: row?.returns ?? 0,
    };
  });
}

/**
 * The period's totals and those of its comparison window, each folded
 * whole, so a customer who came on two days is counted once. The cards need
 * no more, so they land before the chart and best sellers do (measured on
 * the 50k rig: the fold by product is the dashboard's slowest read).
 */
const totals = cache(async (scope: DashboardScope) => {
  const { viewer, clock } = scope;
  const { from, to } = await periodOf(scope);
  const compare = await comparisonOf(scope);
  const fold = (window: SaleFactWindow) => foldSaleFactsBy(window, viewer, ["all"], clock.currency).then((folds) => folds.all[0] ?? null);
  const [now, before, books, booksBefore] = await Promise.all([
    fold(windowOf(scope, { from, to })),
    compare ? fold(windowOf(scope, { from: compare.from, to: compare.to }, compare.until)) : null,
    booksProfit(scope, from, to),
    compare ? booksProfit(scope, compare.from, compare.to) : null,
  ]);
  return { now, before, compare, books, booksBefore };
});

/**
 * rst-t2: the Profit card reads the books, as the Financial Summary does (lib/dashboard/finance-data.ts, the profit and
 * loss): net profit over the card's days and branch, and its share of net sales. Over the month the summary covers the
 * two show one figure. Null (the card falls back to the sales' margin) for a viewer who may not read the books.
 */
async function booksProfit(scope: DashboardScope, from: string, to: string): Promise<{ margin: number; marginPercent: number | null } | null> {
  const { viewer } = scope;
  if (!viewer.canViewCost || !hasPermission(viewer.permissions, ["accounting.view", "reports.finance"])) return null;
  try {
    const { figures } = await profitAndLoss(viewer.scope, { from, to, locationId: scope.locationId });
    return { margin: figures.netProfit, marginPercent: figures.netSales !== 0 ? Math.round((figures.netProfit / Math.abs(figures.netSales)) * 10000) / 100 : null };
  } catch {
    return null;
  }
}

export async function dashboardTotals(scope: DashboardScope): Promise<DashboardTotals> {
  const { now: current, before, compare, books, booksBefore } = await totals(scope);
  const { currency } = scope.clock;
  const empty: FactRow = { key: null, ...NO_FACTS };
  const now = current ?? empty;
  const previous = before ?? empty;
  return {
    collected: collectedOf(now, currency),
    // What the period's sales still owe today ("… still due" on the sales card).
    due: now.stillDue,
    net: now.net,
    sales: now.sales,
    customers: now.customers,
    returns: now.returns,
    qty: now.qty,
    avgBasket: averageSale(now, currency),
    // The books' figures (when the viewer may read them) over the sales' margin; coverage stays the sales'.
    ...marginOf(now, currency),
    ...(books ?? {}),
    previous: compare
      ? {
          collected: collectedOf(previous, currency),
          net: previous.net,
          sales: previous.sales,
          customers: previous.customers,
          returns: previous.returns,
          avgBasket: averageSale(previous, currency),
          marginPercent: (booksBefore ?? marginOf(previous, currency)).marginPercent,
        }
      : null,
    basis: compare?.basis ?? null,
  };
}

export interface DashboardTopProduct {
  productId: string;
  name: string;
  qty: number;
  collected: number;
  /** The product's first picture, when it has one. */
  image: string | null;
  /** Its category's name; empty when it has none. */
  category: string;
}

/** The period by product: the slowest fold, read only by the best sellers. */
const productFold = cache(async (scope: DashboardScope) => {
  const { from, to } = await periodOf(scope);
  const folds = await foldSaleFactsBy(windowOf(scope, { from, to }), scope.viewer, ["product"], scope.clock.currency);
  return folds.product;
});

/** Units each product sold in the period, by product id: the overview's running low ranks by them (dashboard v4). */
export async function dashboardProductUnits(scope: DashboardScope): Promise<Map<string, number>> {
  return new Map((await productFold(scope)).map((row) => [String(row.key), row.qty]));
}

/** The period's best sellers, by quantity sold, with their picture and category (D7). */
export async function dashboardTopProducts(scope: DashboardScope, limit = 5): Promise<DashboardTopProduct[]> {
  const { clock } = scope;
  const rows = (await productFold(scope))
    .map((row) => ({ productId: String(row.key), name: row.name ?? "", qty: row.qty, collected: collectedOf(row, clock.currency) }))
    .filter((row) => row.qty > 0)
    // By quantity sold (dashboard v4's design), the money breaking a tie.
    .sort((a, b) => b.qty - a.qty || b.collected - a.collected)
    .slice(0, limit);
  const thumbs = await productThumbs(rows.map((row) => row.productId));
  const names = await categoryNames([...thumbs.values()].map((thumb) => thumb.categoryId).filter(Boolean));
  return rows.map((row) => {
    const thumb = thumbs.get(row.productId);
    return { ...row, image: thumb?.image ?? null, category: thumb?.categoryId ? (names.get(thumb.categoryId) ?? "") : "" };
  });
}

export interface DashboardRegisters {
  open: number;
  registers: number;
  /** Of the open ones, those opened on an earlier business day: whoever opened them, still to be counted and closed. */
  stale: number;
}

/** Drawers open right now, out of the active registers at the branches shown, and how many were left from an earlier day. */
export async function dashboardRegisters({ viewer, clock, locationId }: DashboardScope): Promise<DashboardRegisters> {
  const open = and(branchCondition(viewer.scope, locationId, registerSessions.locationId), eq(registerSessions.status, "open"));
  const [openCount, registerCount, stale] = await Promise.all([
    db.$count(registerSessions, open),
    db.$count(registers, and(branchCondition(viewer.scope, locationId, registers.locationId), eq(registers.isActive, true))),
    db.$count(registerSessions, and(open, lt(registerSessions.openedAt, dayStart(clock.today, clock.timezone)))),
  ]);
  return { open: openCount, registers: registerCount, stale };
}

export interface DashboardDues {
  amount: number;
  sales: number;
  customers: number;
}

/** What customers still owe on sales (credit and deposit dues), from the sales themselves. */
export async function dashboardDues({ viewer, clock, locationId }: DashboardScope): Promise<DashboardDues> {
  // A walk-in's sale has no customer: `count(distinct …)` leaves its NULL out.
  const [row] = await db
    .select({
      amount: sql<number>`coalesce(sum(${sales.due}), 0)`.mapWith(Number),
      sales: sql<number>`count(*)::int`,
      customers: sql<number>`count(distinct ${sales.customerId})::int`,
    })
    .from(sales)
    .where(and(branchCondition(viewer.scope, locationId, sales.locationId), gt(sales.due, 0), ne(sales.status, "voided")));
  return {
    amount: quantizeToCurrency(row?.amount ?? 0, clock.currency),
    sales: row?.sales ?? 0,
    customers: row?.customers ?? 0,
  };
}

/** Items at or below their reorder point at the branches shown (I1's list). */
export async function dashboardLowStock({ viewer, locationId }: DashboardScope): Promise<number> {
  if (!locationId) return countLowStock(viewer);
  return countLowStock({ ...viewer, scope: { ...viewer.scope, locationIds: [locationId] } });
}
