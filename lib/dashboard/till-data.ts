import "server-only";

import { cache } from "react";
import { and, desc, eq, gt, gte, inArray, ne, sql } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { addDays, businessDay } from "@/lib/dates/business-time";
import { periodOf, type DashboardScope } from "@/lib/dashboard/dashboard-data";
import { closedDrawerCondition, closedDrawers } from "@/lib/dashboard/drawers";
import {
  drawerStaleness,
  hidesShiftMoney,
  normalizeSalesTargets,
  SALES_TARGET_PERIODS,
  targetWindows,
  type DrawerStaleness,
  type SalesTargetPeriod,
} from "@/lib/dashboard/till-home";
import { db } from "@/lib/pg/client";
import { kioskOrders, registers, registerSessionClosings, registerSessions, sales, transfers, users } from "@/lib/pg/schema";
import { daysInPeriod } from "@/lib/reports/report-period";
import { branchCondition, type ReportViewer } from "@/lib/reports/report-context";
import { locationNames, registerNames, userNames } from "@/lib/reports/report-names";
import { averageSale, foldSaleFactsBy, NO_FACTS, type FactRow } from "@/lib/reports/sales/sale-facts";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The till view's figures (cashier dashboard audit, R1–R5): the drawers the
 * viewer is working, their own sales, what waits on them, and their sales
 * targets. Like the rest of the dashboard, each section reads its own and
 * streams in on its own, never cached across requests; sections that need
 * the same answer share it through React's request cache, keyed on the
 * page's one scope (or viewer) object.
 *
 * "Mine" is a drawer the viewer opened or has rung a sale in: a cashier who
 * switched in at a shared till is working it too (shift audit R5).
 */

export interface TillShift {
  id: string;
  number: string;
  registerId: string;
  registerName: string;
  branchName: string;
  openedAt: string;
  openedById: string;
  openedByName: string;
  openingFloat: number;
  /** Sales rung up in this drawer, voids left out; `mySales` of them by the viewer. */
  sales: number;
  mySales: number;
  staleness: DrawerStaleness;
}

export interface TillOtherDrawer {
  registerName: string;
  branchName: string;
  openedByName: string;
  openedAt: string;
}

export interface TillShifts {
  mine: TillShift[];
  /** Other drawers open at the branches shown, newest first, at most three. */
  others: TillOtherDrawer[];
  othersTotal: number;
  /** Active registers at the branches shown. */
  registers: number;
}

/** Open drawers read at most: a business has a handful of tills, not hundreds. */
const OPEN_DRAWERS_READ = 100;
const OTHERS_SHOWN = 3;

interface OpenDrawerDoc {
  _id: string;
  number: string;
  registerId: string;
  locationId: string;
  openedBy: string;
  openedAt: Date;
  openingFloat: number;
}

/** Each open drawer's sales, and how many of them the viewer rang up. */
async function drawerSales(ids: string[], userId: string): Promise<Map<string, { sales: number; mine: number }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: sales.registerSessionId,
      sales: sql<number>`count(*)::int`,
      mine: sql<number>`(count(*) filter (where ${eq(sales.cashierId, userId)}))::int`,
    })
    .from(sales)
    .where(and(inArray(sales.registerSessionId, ids), ne(sales.status, "voided")))
    .groupBy(sales.registerSessionId);
  return new Map(rows.map((row) => [String(row.id), { sales: row.sales, mine: row.mine }]));
}

/** R1 (G1, G3): the viewer's drawers and the others open at the branches shown. */
export const tillShifts = cache(async ({ viewer, clock, locationId }: DashboardScope): Promise<TillShifts> => {
  const [open, registerCount] = await Promise.all([
    db
      .select({
        _id: registerSessions._id,
        number: registerSessions.number,
        registerId: registerSessions.registerId,
        locationId: registerSessions.locationId,
        openedBy: registerSessions.openedBy,
        openedAt: registerSessions.openedAt,
        openingFloat: registerSessions.openingFloat,
      })
      .from(registerSessions)
      .where(and(branchCondition(viewer.scope, locationId, registerSessions.locationId), eq(registerSessions.status, "open")))
      .orderBy(desc(registerSessions.openedAt), desc(registerSessions._id))
      .limit(OPEN_DRAWERS_READ),
    db.$count(registers, and(branchCondition(viewer.scope, locationId, registers.locationId), eq(registers.isActive, true))),
  ]);
  const counts = await drawerSales(
    open.map((drawer) => drawer._id),
    viewer.userId,
  );
  const isMine = (drawer: OpenDrawerDoc) => String(drawer.openedBy) === viewer.userId || (counts.get(String(drawer._id))?.mine ?? 0) > 0;
  const mine = open.filter(isMine);
  const others = open.filter((drawer) => !isMine(drawer));
  const named = [...mine, ...others.slice(0, OTHERS_SHOWN)];
  const [registerName, branchName, userName] = await Promise.all([
    registerNames(named.map((drawer) => drawer.registerId)),
    locationNames(named.map((drawer) => drawer.locationId)),
    userNames(named.map((drawer) => drawer.openedBy)),
  ]);
  const place = (drawer: OpenDrawerDoc) => ({
    registerName: registerName.get(String(drawer.registerId)) ?? "",
    branchName: branchName.get(String(drawer.locationId)) ?? "",
    openedByName: userName.get(String(drawer.openedBy)) ?? "",
    openedAt: new Date(drawer.openedAt).toISOString(),
  });
  return {
    mine: mine.map((drawer) => {
      const count = counts.get(String(drawer._id));
      return {
        id: String(drawer._id),
        number: drawer.number,
        registerId: String(drawer.registerId),
        openedById: String(drawer.openedBy),
        openingFloat: drawer.openingFloat ?? 0,
        sales: count?.sales ?? 0,
        mySales: count?.mine ?? 0,
        staleness: drawerStaleness({
          openedDay: businessDay(new Date(drawer.openedAt), clock.timezone),
          today: clock.today,
          openedById: String(drawer.openedBy),
          userId: viewer.userId,
        }),
        ...place(drawer),
      };
    }),
    others: others.slice(0, OTHERS_SHOWN).map(place),
    othersTotal: others.length,
    registers: registerCount,
  };
});

/**
 * Whether the viewer is working a drawer at any of their branches, whatever
 * branch the page is filtered to: the blind-close rule (G9) must not be
 * dodged by looking at another branch.
 */
const worksAnOpenDrawer = cache(async (viewer: ReportViewer): Promise<boolean> => {
  const open = await db
    .select({ _id: registerSessions._id, openedBy: registerSessions.openedBy })
    .from(registerSessions)
    .where(and(branchCondition(viewer.scope, null, registerSessions.locationId), eq(registerSessions.status, "open")))
    .limit(OPEN_DRAWERS_READ);
  if (open.some((drawer) => drawer.openedBy === viewer.userId)) return true;
  if (open.length === 0) return false;
  const [sale] = await db
    .select({ _id: sales._id })
    .from(sales)
    .where(and(inArray(sales.registerSessionId, open.map((drawer) => drawer._id)), eq(sales.cashierId, viewer.userId)))
    .limit(1);
  return Boolean(sale);
});

const blindCloseOn = cache(async (): Promise<boolean> => normalizePosSettings((await getSettingsLean()).pos).blindClose);

/** G9: the viewer's own money figures are hidden while they work a drawer under a blind close. */
export async function tillHidesMoney({ viewer }: DashboardScope): Promise<boolean> {
  const [blindClose, hasOpenShift] = await Promise.all([blindCloseOn(), worksAnOpenDrawer(viewer)]);
  return hidesShiftMoney({ blindClose, permissions: viewer.permissions, hasOpenShift });
}

// ---------------------------------------------------------------- own sales

export interface TillOwnTotals {
  /** After discounts and returns, before tax: Sales History's and commission's figure. */
  net: number;
  sales: number;
  averageSale: number;
  qty: number;
  customers: number;
  returns: number;
  previous: { net: number; sales: number; qty: number } | null;
}

/**
 * R2 (G4): the viewer's own sales over the page's period, and as many days
 * just before: sales they rang up and returns they took, at the branches
 * shown (Sales History G10's cashier window).
 */
export async function tillOwnTotals(scope: DashboardScope): Promise<TillOwnTotals> {
  const { viewer, clock, locationId } = scope;
  const { from, to, all } = await periodOf(scope);
  const fold = (period: { from: string; to: string }) =>
    foldSaleFactsBy({ period, timezone: clock.timezone, locationId, cashierId: viewer.userId }, viewer, ["all"], clock.currency).then(
      (folds): FactRow => folds.all[0] ?? { key: null, ...NO_FACTS },
    );
  const days = daysInPeriod(from, to);
  const [now, before] = await Promise.all([fold({ from, to }), all ? null : fold({ from: addDays(from, -days), to: addDays(from, -1) })]);
  return {
    net: now.net,
    sales: now.sales,
    averageSale: averageSale(now, clock.currency),
    qty: now.qty,
    customers: now.customers,
    returns: now.returns,
    previous: before ? { net: before.net, sales: before.sales, qty: before.qty } : null,
  };
}

// ---------------------------------------------------------------- recent sales

export interface TillRecentSale {
  id: string;
  number: string;
  soldAt: string;
  total: number;
  due: number;
  status: string;
  customerName: string;
}

/** R3 (G6): the viewer's latest sales at the branches shown, newest first. */
export async function tillRecentSales({ viewer, locationId }: DashboardScope, limit = 8): Promise<TillRecentSale[]> {
  const rows = await db
    .select({ _id: sales._id, number: sales.number, soldAt: sales.soldAt, total: sales.total, due: sales.due, status: sales.status, customerName: sales.customerName })
    .from(sales)
    .where(and(branchCondition(viewer.scope, locationId, sales.locationId), eq(sales.cashierId, viewer.userId)))
    .orderBy(desc(sales.soldAt), desc(sales._id))
    .limit(limit);
  return rows.map((row) => ({
    id: row._id,
    number: row.number,
    soldAt: row.soldAt.toISOString(),
    total: row.total,
    due: row.due,
    status: row.status,
    customerName: row.customerName ?? "",
  }));
}

// ---------------------------------------------------------------- needs attention

export interface TillAttention {
  /** Drawers the viewer closed offline past the variance limit, waiting for a yes. */
  waitingApproval: Array<{ id: string; number: string; registerName: string }>;
  /** For `pos.approve_variance`: closed drawers waiting for anyone's yes. */
  approvals: number;
  /** Stock the viewer asked another branch for (branch audit G3), answered or not, over the last two weeks. */
  requests: { waiting: number; approved: number; declined: number };
  /** New customer orders waiting for a till, scoped to the viewer's branches. */
  kioskWaiting: number;
}

const REQUESTS_LOOKBACK_DAYS = 14;
const APPROVAL_SHOWN = 3;

/** R3 (G5): what the server knows is waiting on the viewer; the device adds its own (held orders, unsynced sales). */
export async function tillAttention({ viewer, clock, locationId }: DashboardScope): Promise<TillAttention> {
  const branch = branchCondition(viewer.scope, locationId, registerSessions.locationId);
  const me = viewer.userId;
  const canApprove = hasPermission(viewer.permissions, "pos.approve_variance");
  const since = new Date(clock.now.getTime() - REQUESTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const [waiting, approvals, requests, kioskWaiting] = await Promise.all([
    db
      .select({ _id: registerSessions._id, number: registerSessions.number, registerId: registerSessions.registerId })
      .from(registerSessions)
      .innerJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
      .where(closedDrawerCondition({ branch, waitingApproval: true, closedBy: me }))
      // MongoDB put a missing `closedAt` last when sorting newest first.
      .orderBy(sql`${registerSessions.closedAt} desc nulls last`, desc(registerSessions._id))
      .limit(APPROVAL_SHOWN),
    canApprove ? closedDrawers({ branch, waitingApproval: true }) : Promise.resolve(0),
    db
      .select({ status: transfers.status, count: sql<number>`count(*)::int` })
      .from(transfers)
      .where(
        and(
          branchCondition(viewer.scope, locationId, transfers.toLocationId),
          eq(transfers.createdByUserId, me),
          // Any of its events is the request (`"events.type": "requested"`).
          sql`${transfers.events} @> ${JSON.stringify([{ type: "requested" }])}::jsonb`,
          inArray(transfers.status, ["requested", "ready_to_ship", "in_transit", "declined"]),
          gte(transfers.updatedAt, since),
        ),
      )
      .groupBy(transfers.status),
    db.$count(kioskOrders, and(
      branchCondition(viewer.scope, locationId, kioskOrders.locationId),
      eq(kioskOrders.status, "placed"),
      gt(kioskOrders.expiresAt, clock.now),
    )),
  ]);
  const registerName = await registerNames(waiting.map((drawer) => drawer.registerId));
  const byStatus = new Map<string, number>(requests.map((row) => [row.status, row.count]));
  return {
    waitingApproval: waiting.map((drawer) => ({ id: drawer._id, number: drawer.number, registerName: registerName.get(drawer.registerId) ?? "" })),
    approvals,
    requests: {
      waiting: byStatus.get("requested") ?? 0,
      approved: (byStatus.get("ready_to_ship") ?? 0) + (byStatus.get("in_transit") ?? 0),
      declined: byStatus.get("declined") ?? 0,
    },
    kioskWaiting,
  };
}

// ---------------------------------------------------------------- targets

export interface TillTargetRow {
  period: SalesTargetPeriod;
  target: number;
  /** Net sales (after returns, before tax) the viewer rang up in the period so far, at all their branches. */
  achieved: number;
}

/**
 * R5 (G8): the viewer's targets from the staff page, each against what they
 * sold so far this day, week (from Monday) and month. Whole-person figures:
 * the page's branch filter does not split a target. Empty when none is set.
 */
export async function tillTargets({ viewer, clock }: DashboardScope): Promise<TillTargetRow[]> {
  const [user] = await db.select({ salesTargets: users.salesTargets }).from(users).where(eq(users.id, viewer.userId)).limit(1);
  const targets = normalizeSalesTargets(user?.salesTargets);
  const windows = targetWindows(clock.today);
  const set = SALES_TARGET_PERIODS.filter((period) => targets[period] !== null);
  const achieved = await Promise.all(
    set.map((period) =>
      foldSaleFactsBy({ period: windows[period], timezone: clock.timezone, locationId: null, cashierId: viewer.userId }, viewer, ["all"], clock.currency).then(
        (folds) => folds.all[0]?.net ?? 0,
      ),
    ),
  );
  return set.map((period, index) => ({ period, target: targets[period]!, achieved: achieved[index]! }));
}
