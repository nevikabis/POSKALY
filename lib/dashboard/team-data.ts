import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, eq, inArray, type AnyColumn } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { closedDrawers } from "@/lib/dashboard/drawers";
import { normalizeSalesTargets } from "@/lib/dashboard/till-home";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { purchaseOrders, registerSessions, stockAdjustments, stockCounts, transfers, users } from "@/lib/pg/schema";
import { registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionsOf } from "@/lib/pos/register-session-record";
import { branchCondition } from "@/lib/reports/report-context";
import { registerNames, userNames } from "@/lib/reports/report-names";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The manager's and owner's running of the shop (role dashboards R5): what
 * waits for their yes, who is on the till now and how each cashier's day
 * is going, at the branches shown.
 */

export interface ApprovalItem {
  kind: "adjustments" | "counts" | "drawers" | "requests" | "orders";
  count: number;
  href: string;
}

/**
 * R5 (G1): everything waiting for someone's yes, each kind to someone who may
 * give it: adjustments and counts (`inventory.approve`), drawer counts off
 * past the limit (`pos.approve_variance`), stock another branch asked for
 * (`inventory.transfer`), and orders drafted but not sent (`purchasing.approve`).
 */
export async function approvalsWaiting({ viewer, locationId }: DashboardScope): Promise<ApprovalItem[]> {
  const can = (key: string) => hasPermission(viewer.permissions, key);
  const at = (column: AnyColumn) => branchCondition(viewer.scope, locationId, column);
  const kinds: Array<[ApprovalItem["kind"], boolean, () => Promise<number>, string]> = [
    [
      "adjustments",
      can("inventory.approve"),
      () => db.$count(stockAdjustments, and(eq(stockAdjustments.status, "pending"), at(stockAdjustments.locationId))),
      "/inventory/adjustments?status=pending",
    ],
    ["counts", can("inventory.approve"), () => db.$count(stockCounts, and(eq(stockCounts.status, "submitted"), at(stockCounts.locationId))), "/inventory/counts?status=submitted"],
    ["drawers", can("pos.approve_variance"), () => closedDrawers({ branch: at(registerSessions.locationId), waitingApproval: true }), "/sales/register-sessions?status=closed"],
    ["requests", can("inventory.transfer"), () => db.$count(transfers, and(eq(transfers.status, "requested"), at(transfers.fromLocationId))), "/inventory/transfers?status=requested"],
    ["orders", can("purchasing.approve"), () => db.$count(purchaseOrders, and(eq(purchaseOrders.status, "draft"), at(purchaseOrders.locationId))), "/purchases/orders?status=draft"],
  ];
  const wanted = kinds.filter(([, allowed]) => allowed);
  const counts = await Promise.all(wanted.map(([, , read]) => read()));
  return wanted.map(([kind, , , href], index) => ({ kind, count: counts[index]!, href })).filter((item) => item.count > 0);
}

export interface TeamDrawer {
  id: string;
  register: string;
  /** Who opened it, so the shift table (admin dashboard v2, D11) puts it on their row. */
  cashierId: string;
  cashier: string;
  openedAt: string;
  sales: number;
  /** What the drawer should hold now; null where the viewer may not see it (blind close). */
  expectedCash: number | null;
}

export interface TeamCashier {
  id: string;
  name: string;
  sales: number;
  /** After discounts and returns, before tax. */
  net: number;
  /** Their daily target from the staff page; null for none. */
  target: number | null;
}

export interface TeamToday {
  drawers: TeamDrawer[];
  /** The cash all open drawers should hold; null where the viewer may not see it. */
  drawerCash: number | null;
  cashiers: TeamCashier[];
}

const DRAWERS_SHOWN = 20;
const CASHIERS_SHOWN = 8;

/**
 * R5 (G5): the drawers open now with who opened them, and each cashier's
 * sales today with their daily target. What a drawer should hold shows only
 * to someone who may see it (no blind close, or `pos.view_expected_cash`).
 */
export async function teamToday({ viewer, clock, locationId }: DashboardScope): Promise<TeamToday> {
  const [settings, open, folds] = await Promise.all([
    getSettingsLean(),
    db
      .select()
      .from(registerSessions)
      .where(and(branchCondition(viewer.scope, locationId, registerSessions.locationId), eq(registerSessions.status, "open")))
      .orderBy(asc(registerSessions.openedAt), asc(registerSessions._id))
      .limit(DRAWERS_SHOWN)
      .then((rows) => registerSessionsOf(rows)),
    foldSaleFactsBy({ period: { from: clock.today, to: clock.today }, timezone: clock.timezone, locationId }, viewer, ["staff"], clock.currency),
  ]);
  const seesCash = !normalizePosSettings(settings.pos).blindClose || hasPermission(viewer.permissions, "pos.view_expected_cash");
  const staff = folds.staff.filter((row) => typeof row.key === "string" && isValidId(row.key) && (row.sales > 0 || row.net !== 0));
  staff.sort((a, b) => b.net - a.net);
  const shownStaff = staff.slice(0, CASHIERS_SHOWN);
  const [totals, registers, names, targets] = await Promise.all([
    Promise.all(open.map((session) => registerSessionTotals(session))),
    registerNames(open.map((session) => session.registerId)),
    userNames([...open.map((session) => session.openedBy), ...shownStaff.map((row) => row.key)]),
    shownStaff.length > 0
      ? db
          .select({ id: users.id, salesTargets: users.salesTargets })
          .from(users)
          .where(inArray(users.id, shownStaff.map((row) => String(row.key).toLowerCase())))
      : [],
  ]);
  const targetOf = new Map(targets.map((user) => [user.id, normalizeSalesTargets(user.salesTargets).daily]));
  return {
    drawers: open.map((session, index) => ({
      id: String(session._id),
      register: registers.get(String(session.registerId)) ?? "",
      cashierId: String(session.openedBy),
      cashier: names.get(String(session.openedBy)) ?? "",
      openedAt: new Date(session.openedAt).toISOString(),
      sales: totals[index]!.salesCount,
      expectedCash: seesCash ? totals[index]!.expectedCash : null,
    })),
    drawerCash: seesCash ? quantizeToCurrency(totals.reduce((sum, total) => sum + total.expectedCash, 0), clock.currency) : null,
    cashiers: shownStaff.map((row) => ({
      id: String(row.key),
      name: names.get(String(row.key)) ?? "",
      sales: row.sales,
      net: row.net,
      target: targetOf.get(String(row.key)) ?? null,
    })),
  };
}
