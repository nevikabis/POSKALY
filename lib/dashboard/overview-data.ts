import "server-only";

import { cache } from "react";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, ne, sql, type AnyColumn } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { addDays, businessMinuteOfDay } from "@/lib/dates/business-time";
import { bucketOf, bucketPoints, comparisonOf, periodOf, type DashboardScope } from "@/lib/dashboard/dashboard-data";
import {
  BUSY_HOURS_DAYS,
  busyHoursGrid,
  changeOf,
  comparisonWindow,
  SLOT_MINUTES,
  SLOTS_PER_DAY,
  topWithOther,
  type BusyHours,
  type Change,
  type ComparisonWindow,
  type MixSlice,
} from "@/lib/dashboard/overview-shape";
import { closedDrawers } from "@/lib/dashboard/drawers";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { customers, locations, registers, registerSessions, saleReturnLines, saleReturns, sales, saleTenders } from "@/lib/pg/schema";
import { registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionsOf } from "@/lib/pos/register-session-record";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { categoryNames, locationNames, registerNames, userNames } from "@/lib/reports/report-names";
import { foldSaleFactsBy, marginOf, NO_FACTS, type FactRow } from "@/lib/reports/sales/sale-facts";
import { moneyByTender } from "@/lib/reports/sales/sales-by-tender";
import type { SalePaymentStatus } from "@/lib/sales/sale-types";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The owner's overview beyond the period's totals: the sales overview, each
 * branch's period and the till now (dashboard v3, 2026-10-20), the category
 * mix (D6), the busy hours (D10) and the latest till activity (D9 of admin
 * dashboard v2). Each widget awaits only its own read; sales come from the
 * reports' one aggregation.
 */

/** A bucket of the sales overview: ten minutes of a day ("0"–"143"), a day or a month ("2026-10"). */
export type OverviewBucket = "slot" | "day" | "month";

export interface SalesOverviewPoint {
  key: string;
  /** Net sales, after discounts and returns, before tax. */
  net: number;
  /** Of it, what was rung up at a register (the rest came in through the back office). */
  till: number;
  /** The comparison window's figures at the same place; null for all time. */
  previous: number | null;
  previousTill: number | null;
}

export interface SalesOverview {
  bucket: OverviewBucket;
  points: SalesOverviewPoint[];
  /** The slot today has reached; null for any other period. */
  nowSlot: number | null;
  basis: ComparisonWindow["basis"] | null;
}

/**
 * The sales overview (dashboard v3, 2026-10-20; v4's ten-minute slots): the
 * period's net sales every ten minutes for one day, else by day (or month),
 * each split into what was rung up at a register and what came in through
 * the back office, against the comparison window by the same buckets. For
 * today the window is the whole of last week's same day, so its grey bars
 * show how that day went on.
 */
export const dashboardSalesOverview = cache(async (scope: DashboardScope): Promise<SalesOverview> => {
  const { viewer, clock, locationId } = scope;
  const period = await periodOf(scope);
  const compare = await comparisonOf(scope);
  const days = bucketOf(period.from, period.to);
  const bucket: OverviewBucket = days === "hour" ? "slot" : days;
  const group = bucket === "slot" ? "ten-minute" : bucket;
  const fold = (from: string, to: string, tillOnly: boolean) =>
    foldSaleFactsBy({ period: { from, to }, timezone: clock.timezone, locationId, ...(tillOnly ? { tillOnly } : {}) }, viewer, [group], clock.currency).then(
      (folds) => new Map(folds[group].map((row) => [String(row.key), row.net])),
    );
  const [now, nowTill, before, beforeTill] = await Promise.all([
    fold(period.from, period.to, false),
    fold(period.from, period.to, true),
    compare ? fold(compare.from, compare.to, false) : null,
    compare ? fold(compare.from, compare.to, true) : null,
  ]);
  const keysOf = (from: string, to: string) =>
    bucket === "slot"
      ? Array.from({ length: SLOTS_PER_DAY }, (_, slot) => String(slot))
      : bucketPoints(bucket, from, to, [], clock.currency).map((point) => point.key);
  const keys = keysOf(period.from, period.to);
  const previousKeys = compare ? keysOf(compare.from, compare.to) : [];
  const today = period.from === clock.today && period.to === clock.today;
  const previousAt = (figures: Map<string, number> | null, index: number) => {
    if (!figures) return null;
    const key = previousKeys[index];
    return key === undefined ? 0 : (figures.get(key) ?? 0);
  };
  return {
    bucket,
    points: keys.map((key, index) => ({
      key,
      net: now.get(key) ?? 0,
      till: nowTill.get(key) ?? 0,
      previous: previousAt(before, index),
      previousTill: previousAt(beforeTill, index),
    })),
    nowSlot: bucket === "slot" && today ? Math.floor(businessMinuteOfDay(clock.now, clock.timezone) / SLOT_MINUTES) : null,
    basis: compare?.basis ?? null,
  };
});

export interface KpiExtras {
  /** Customers first saved in the period who bought in it; null for all time, where every customer is new. */
  newCustomers: number | null;
  /** Units taken back in the period (gift cards left out, as in the sales). */
  returnedUnits: number;
}

/** What the figures row adds to the period's totals: new customers and units returned. */
export async function dashboardKpiExtras(scope: DashboardScope): Promise<KpiExtras> {
  const { viewer, clock, locationId } = scope;
  const period = await periodOf(scope);
  const { start, end } = periodInstants(period, clock.timezone);
  const inPeriod = (column: AnyColumn) => and(gte(column, start), lt(column, end));
  // The customers who bought in the period (a walk-in has none).
  const buyers = db
    .select({ customerId: sales.customerId })
    .from(sales)
    .where(and(branchCondition(viewer.scope, locationId, sales.locationId), inPeriod(sales.soldAt), ne(sales.status, "voided"), isNotNull(sales.customerId)));
  const [newCustomers, [returned]] = await Promise.all([
    period.all ? null : db.$count(customers, and(inArray(customers._id, buyers), inPeriod(customers.createdAt))),
    db
      .select({ qty: sql<number>`coalesce(sum(${saleReturnLines.qty}), 0)`.mapWith(Number) })
      .from(saleReturnLines)
      .innerJoin(saleReturns, eq(saleReturns._id, saleReturnLines.returnId))
      .where(and(branchCondition(viewer.scope, locationId, saleReturns.locationId), inPeriod(saleReturns.returnedAt), ne(saleReturnLines.kind, "gift_card"))),
  ]);
  return { newCustomers, returnedUnits: Math.round((returned?.qty ?? 0) * 1000) / 1000 };
}

export interface BranchFigures {
  net: number;
  sales: number;
  /** Null when nothing sold there had a known cost. */
  margin: number | null;
  marginPercent: number | null;
}

export interface BranchRow extends BranchFigures {
  id: string;
  name: string;
  /** Net sales against the comparison window; null for all time or nothing either side. */
  change: Change | null;
  /** Net sales over the seven days ending on the period's last, oldest first. */
  trend: number[];
}

export interface BranchPerformance {
  rows: BranchRow[];
  total: BranchFigures;
}

const BRANCH_TREND_DAYS = 7;

/**
 * Each branch's period (dashboard v3): net sales, sales and margin, the
 * change against the comparison window and the last seven days' line. Over
 * every branch the viewer may see, whatever branch the page is filtered to:
 * the picked one is marked, not the only one. Active branches always show;
 * a closed one only while it has figures.
 */
export async function dashboardBranchPerformance(scope: DashboardScope): Promise<BranchPerformance> {
  const { viewer, clock } = scope;
  const period = await periodOf({ ...scope, locationId: null });
  const compare = comparisonWindow(period, clock);
  const trendFrom = addDays(period.to, -(BRANCH_TREND_DAYS - 1));
  const window = (from: string, to: string, until?: Date) => ({ period: { from, to }, timezone: clock.timezone, locationId: null, ...(until ? { until } : {}) });
  const { locationIds } = viewer.scope;
  const [now, before, trend, branches] = await Promise.all([
    foldSaleFactsBy(window(period.from, period.to), viewer, ["branch", "all"], clock.currency),
    compare ? foldSaleFactsBy(window(compare.from, compare.to, compare.until), viewer, ["branch"], clock.currency) : null,
    foldSaleFactsBy(window(trendFrom, period.to), viewer, ["branch-day"], clock.currency),
    locationIds?.length === 0
      ? []
      : db
          .select({ _id: locations._id, name: locations.name, isActive: locations.isActive })
          .from(locations)
          .where(locationIds === null ? undefined : inArray(locations._id, locationIds))
          .orderBy(asc(locations._id)),
  ]);
  const figuresOf = (row: FactRow | undefined): BranchFigures => {
    const facts: FactRow = row ?? { key: null, ...NO_FACTS };
    const { margin, marginPercent } = marginOf(facts, clock.currency);
    return { net: facts.net, sales: facts.sales, margin, marginPercent };
  };
  const nowOf = new Map(now.branch.map((row) => [String(row.key), row]));
  const beforeOf = new Map((before?.branch ?? []).map((row) => [String(row.key), row.net]));
  const trendOf = new Map(trend["branch-day"].map((row) => [String(row.key), row.net]));
  const trendDays = Array.from({ length: BRANCH_TREND_DAYS }, (_, index) => addDays(trendFrom, index));
  const rows: BranchRow[] = [];
  for (const branch of branches) {
    const id = String(branch._id);
    const figures = figuresOf(nowOf.get(id));
    const row: BranchRow = {
      ...figures,
      id,
      name: branch.name,
      change: before ? changeOf(figures.net, beforeOf.get(id) ?? 0) : null,
      trend: trendDays.map((day) => trendOf.get(`${id}:${day}`) ?? 0),
    };
    if (branch.isActive !== false || row.net !== 0 || row.sales > 0 || row.trend.some((value) => value !== 0)) rows.push(row);
  }
  rows.sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  return { rows, total: figuresOf(now.all[0]) };
}

export interface PosDrawer {
  id: string;
  register: string;
  branch: string;
  cashier: string;
  openedAt: string;
  sales: number;
  /** What the drawer should hold now; null where the viewer may not see it (blind close). */
  expectedCash: number | null;
  /** Opened on an earlier business day: still to be counted and closed. */
  stale: boolean;
}

export interface PosOperations {
  /** Money taken today less what went back out, by way of paying, largest first; a sale on account is no money taken. */
  payments: Array<{ method: string; amount: number }>;
  drawers: PosDrawer[];
  /** Drawers open, beyond those listed. */
  open: number;
  /** Active registers at the branches shown. */
  registers: number;
  voids: number;
  returns: number;
  /** Drawer counts off past the limit, waiting for a yes; null for someone who may not give it. */
  varianceToApprove: number | null;
}

const DRAWERS_SHOWN = 5;

/**
 * The till now (dashboard v3), whatever the period: today's money by way of
 * paying, the drawers open with who opened them and what each should hold
 * (where the viewer may see it; no blind close, or `pos.view_expected_cash`),
 * drawers left open from an earlier day first, and today's voids, returns
 * and counts waiting for approval.
 */
export async function dashboardPosOperations({ viewer, clock, locationId }: DashboardScope): Promise<PosOperations> {
  const at = (column: AnyColumn) => branchCondition(viewer.scope, locationId, column);
  const { start, end } = periodInstants({ from: clock.today, to: clock.today }, clock.timezone);
  const today = (column: AnyColumn) => and(gte(column, start), lt(column, end));
  const mayApprove = hasPermission(viewer.permissions, "pos.approve_variance");
  const openHere = and(at(registerSessions.locationId), eq(registerSessions.status, "open"));
  const [money, open, openCount, registerCount, voids, returns, variance, settings] = await Promise.all([
    moneyByTender({ period: { from: clock.today, to: clock.today }, timezone: clock.timezone, locationId }, viewer),
    db
      .select()
      .from(registerSessions)
      .where(openHere)
      .orderBy(asc(registerSessions.openedAt), asc(registerSessions._id))
      .limit(DRAWERS_SHOWN)
      .then((rows) => registerSessionsOf(rows)),
    db.$count(registerSessions, openHere),
    db.$count(registers, and(at(registers.locationId), eq(registers.isActive, true))),
    db.$count(sales, and(at(sales.locationId), eq(sales.status, "voided"), today(sales.voidedAt))),
    db.$count(saleReturns, and(at(saleReturns.locationId), today(saleReturns.returnedAt))),
    mayApprove ? closedDrawers({ branch: at(registerSessions.locationId), waitingApproval: true }) : null,
    getSettingsLean(),
  ]);
  const seesCash = !normalizePosSettings(settings.pos).blindClose || hasPermission(viewer.permissions, "pos.view_expected_cash");
  const [totals, registerName, branchName, userName] = await Promise.all([
    Promise.all(open.map((session) => registerSessionTotals(session))),
    registerNames(open.map((session) => session.registerId)),
    locationNames(open.map((session) => session.locationId)),
    userNames(open.map((session) => session.openedBy)),
  ]);
  return {
    payments: money
      .filter((entry) => entry.method !== "credit")
      .map((entry) => ({ method: entry.method, amount: quantizeToCurrency(entry.collected - entry.refunded, clock.currency) }))
      .filter((entry) => entry.amount !== 0)
      .sort((a, b) => b.amount - a.amount),
    drawers: open.map((session, index) => ({
      id: String(session._id),
      register: registerName.get(String(session.registerId)) ?? "",
      branch: branchName.get(String(session.locationId)) ?? "",
      cashier: userName.get(String(session.openedBy)) ?? "",
      openedAt: new Date(session.openedAt).toISOString(),
      sales: totals[index]!.salesCount,
      expectedCash: seesCash ? totals[index]!.expectedCash : null,
      stale: new Date(session.openedAt) < start,
    })),
    open: openCount,
    registers: registerCount,
    voids,
    returns,
    varianceToApprove: variance,
  };
}

export interface CategorySlice extends MixSlice<string | null> {
  /** The category's name; empty for "other" and for products without one. */
  name: string;
}

/** D6: the period's net sales by category, the five largest and the rest as one. */
export async function dashboardCategoryMix(scope: DashboardScope): Promise<{ slices: CategorySlice[]; total: number }> {
  const { viewer, clock, locationId } = scope;
  const { from, to } = await periodOf(scope);
  const folds = await foldSaleFactsBy({ period: { from, to }, timezone: clock.timezone, locationId }, viewer, ["category"], clock.currency);
  const slices = topWithOther(folds.category.map((row) => ({ key: row.key === null ? null : String(row.key), amount: row.net })));
  const names = await categoryNames(slices.map((slice) => slice.key).filter((key) => key && key !== "other"));
  return {
    slices: slices.map((slice) => ({ ...slice, name: slice.key && slice.key !== "other" ? (names.get(slice.key) ?? "") : "" })),
    total: slices.reduce((sum, slice) => sum + slice.amount, 0),
  };
}

/** D10: sales rung up per weekday and hour over the last four weeks, whatever the period. */
export async function dashboardBusyHours(scope: DashboardScope): Promise<BusyHours & { from: string; to: string }> {
  const { viewer, clock, locationId } = scope;
  const from = addDays(clock.today, -(BUSY_HOURS_DAYS - 1));
  const folds = await foldSaleFactsBy({ period: { from, to: clock.today }, timezone: clock.timezone, locationId }, viewer, ["weekday-hour"], clock.currency);
  return { ...busyHoursGrid(folds["weekday-hour"]), from, to: clock.today };
}

export interface ActivityItem {
  kind: "sale" | "return" | "void";
  id: string;
  /** The sale it belongs to (a return's or a void's too). */
  saleId: string;
  number: string;
  amount: number;
  at: string;
  /** Who rang it up, took it back or voided it. */
  staff: string;
  customer: string;
  /** A sale's payment status ("paid", "partially_paid", "unpaid"); null for a return or a void. */
  paid: SalePaymentStatus | null;
  /** How it was paid: a sale's (or a voided sale's) tender methods in the order taken; a return's refund method. */
  methods: string[];
}

const ACTIVITY_SHOWN = 5;

/**
 * D9: the latest sales, returns and voids at the branches shown, newest
 * first. Read from the documents themselves: the audit log does not hold
 * sales, and these carry their branch, so the viewer's scope applies.
 */
export async function dashboardActivity({ viewer, locationId }: DashboardScope): Promise<ActivityItem[]> {
  const saleBranch = branchCondition(viewer.scope, locationId, sales.locationId);
  // Newest first; among rows of the same instant, the newer id.
  const [saleRows, voids, returns] = await Promise.all([
    db
      .select({
        _id: sales._id,
        number: sales.number,
        total: sales.total,
        soldAt: sales.soldAt,
        cashierId: sales.cashierId,
        customerName: sales.customerName,
        paymentStatus: sales.paymentStatus,
      })
      .from(sales)
      .where(saleBranch)
      .orderBy(desc(sales.soldAt), desc(sales._id))
      .limit(ACTIVITY_SHOWN),
    db
      .select({ _id: sales._id, number: sales.number, total: sales.total, voidedAt: sales.voidedAt, voidedBy: sales.voidedBy, customerName: sales.customerName })
      .from(sales)
      .where(and(saleBranch, eq(sales.status, "voided"), isNotNull(sales.voidedAt)))
      .orderBy(desc(sales.voidedAt), desc(sales._id))
      .limit(ACTIVITY_SHOWN),
    db
      .select({
        _id: saleReturns._id,
        number: saleReturns.number,
        saleId: saleReturns.saleId,
        total: saleReturns.total,
        returnedAt: saleReturns.returnedAt,
        cashierId: saleReturns.cashierId,
        refundMethod: saleReturns.refundMethod,
      })
      .from(saleReturns)
      .where(branchCondition(viewer.scope, locationId, saleReturns.locationId))
      .orderBy(desc(saleReturns.returnedAt), desc(saleReturns._id))
      .limit(ACTIVITY_SHOWN),
  ]);
  const items: Array<Omit<ActivityItem, "staff"> & { staffId: string | null }> = [
    ...saleRows.map((row) => ({
      kind: "sale" as const,
      id: String(row._id),
      saleId: String(row._id),
      number: row.number,
      amount: row.total,
      at: new Date(row.soldAt).toISOString(),
      staffId: row.cashierId ? String(row.cashierId) : null,
      customer: row.customerName ?? "",
      paid: row.paymentStatus,
      methods: [] as string[],
    })),
    ...voids.map((row) => ({ kind: "void" as const, id: `${row._id}:void`, saleId: String(row._id), number: row.number, amount: row.total, at: new Date(row.voidedAt!).toISOString(), staffId: row.voidedBy ? String(row.voidedBy) : null, customer: row.customerName ?? "", paid: null, methods: [] as string[] })),
    ...returns.map((row) => ({ kind: "return" as const, id: String(row._id), saleId: String(row.saleId), number: row.number, amount: row.total, at: new Date(row.returnedAt).toISOString(), staffId: row.cashierId ? String(row.cashierId) : null, customer: "", paid: null, methods: [row.refundMethod as string] })),
  ];
  items.sort((a, b) => b.at.localeCompare(a.at));
  const shown = items.slice(0, ACTIVITY_SHOWN);
  // A return names its customer through its sale; a sale or a void is paid by its sale's tenders.
  const returnSales = shown.flatMap((item) => (item.kind === "return" ? [item.saleId] : []));
  const paidSales = shown.flatMap((item) => (item.kind === "return" ? [] : [item.saleId]));
  const [names, buyers, tenders] = await Promise.all([
    userNames(shown.map((item) => item.staffId)),
    returnSales.length > 0 ? db.select({ _id: sales._id, customerName: sales.customerName }).from(sales).where(inArray(sales._id, returnSales)) : [],
    paidSales.length > 0
      ? db.select({ saleId: saleTenders.saleId, method: saleTenders.method }).from(saleTenders).where(inArray(saleTenders.saleId, paidSales)).orderBy(asc(saleTenders.saleId), asc(saleTenders.position))
      : [],
  ]);
  const buyerOf = new Map(buyers.map((sale) => [String(sale._id), sale.customerName ?? ""]));
  const methodsOf = new Map<string, string[]>();
  for (const tender of tenders) {
    const methods = methodsOf.get(String(tender.saleId)) ?? [];
    if (!methods.includes(tender.method)) methods.push(tender.method);
    methodsOf.set(String(tender.saleId), methods);
  }
  return shown.map(({ staffId, ...item }) => ({
    ...item,
    customer: item.kind === "return" ? (buyerOf.get(item.saleId) ?? "") : item.customer,
    methods: item.kind === "return" ? item.methods : (methodsOf.get(item.saleId) ?? []),
    staff: staffId ? (names.get(staffId) ?? "") : "",
  }));
}
