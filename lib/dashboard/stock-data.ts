import "server-only";

import { cache } from "react";
import { and, asc, eq, gt, inArray, isNotNull, lt, lte, type AnyColumn } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { addDays } from "@/lib/dates/business-time";
import { dashboardProductUnits, type DashboardScope } from "@/lib/dashboard/dashboard-data";
import { listLowStock } from "@/lib/inventory/low-stock-list";
import type { LowStockRow } from "@/lib/inventory/low-stock-list";
import { dayStartOf } from "@/lib/dashboard/role-dates";
import { productThumbs } from "@/lib/dashboard/product-thumbs";
import { db } from "@/lib/pg/client";
import { products, productVariants, purchaseOrders, stockAdjustments, stockBatches, stockCounts, transfers } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { locationNames } from "@/lib/reports/report-names";

/**
 * The stock keeper's dashboard (role dashboards R2): what is short, what is
 * on its way, what expires, and the stock work waiting at the viewer's
 * branches (the page's branch filter narrows it). The shortages come from the
 * low stock screen's own read (lib/inventory/low-stock-list.ts), so the two
 * never disagree.
 */

/** How far ahead "expiring soon" looks. */
export const EXPIRY_HORIZON_DAYS = 30;

const lowStockQuery = (locationId: string | null, status: "all" | "out" | "negative", limit: number) => ({
  page: 1,
  limit,
  status,
  ...(locationId ? { location: locationId } : {}),
});

export interface StockFigures {
  /** At or below the reorder point (out of stock included). */
  low: number;
  /** Nothing on the shelf; `negative` of them below zero. */
  out: number;
  negative: number;
  /** Transfers on the road to the branches shown. */
  inTransit: number;
  /** Batches still on a shelf that expire within the horizon; `expired` of them already have. */
  expiring: number;
  expired: number;
}

const expiryCounts = cache(async ({ viewer, clock, locationId }: DashboardScope) => {
  const base = and(branchCondition(viewer.scope, locationId, stockBatches.locationId), gt(stockBatches.onHand, 0), isNotNull(stockBatches.expiry));
  const [expiring, expired] = await Promise.all([
    db.$count(stockBatches, and(base, lte(stockBatches.expiry, addDays(clock.today, EXPIRY_HORIZON_DAYS)))),
    db.$count(stockBatches, and(base, lt(stockBatches.expiry, clock.today))),
  ]);
  return { expiring, expired };
});

export async function stockFigures(scope: DashboardScope): Promise<StockFigures> {
  const { viewer, locationId } = scope;
  const [low, out, negative, inTransit, expiry] = await Promise.all([
    listLowStock(lowStockQuery(locationId, "all", 1), viewer).then((result) => result.total),
    listLowStock(lowStockQuery(locationId, "out", 1), viewer).then((result) => result.total),
    listLowStock(lowStockQuery(locationId, "negative", 1), viewer).then((result) => result.total),
    db.$count(transfers, and(eq(transfers.status, "in_transit"), branchCondition(viewer.scope, locationId, transfers.toLocationId))),
    expiryCounts(scope),
  ]);
  return { low, out, negative, inTransit, ...expiry };
}

/** One kind of stock work: how many wait, and the screen that does it. */
export interface StockWorkItem {
  kind: "toShip" | "toReceive" | "requests" | "ordersToReceive" | "ordersLate" | "countsOpen" | "countsToApprove" | "adjustmentsToApprove" | "adjustmentsWaiting";
  count: number;
  href: string;
}

/**
 * R2: the stock work waiting at the branches shown, each kind to someone who
 * may do it: shipping and receiving transfers and answering requests
 * (`inventory.transfer`), receiving deliveries (`purchasing.receive`),
 * counting (`inventory.count`), and deciding counts and adjustments
 * (`inventory.approve`; anyone else who adjusts sees theirs waiting).
 */
export async function stockWork({ viewer, clock, locationId }: DashboardScope): Promise<StockWorkItem[]> {
  const can = (key: string) => hasPermission(viewer.permissions, key);
  const at = (column: AnyColumn) => branchCondition(viewer.scope, locationId, column);
  const todayStart = dayStartOf(clock);
  const open = and(inArray(purchaseOrders.status, ["sent" as const, "partially_received" as const]), at(purchaseOrders.locationId));
  const jobs: Array<[StockWorkItem["kind"], boolean, () => Promise<number>, string]> = [
    ["toShip", can("inventory.transfer"), () => db.$count(transfers, and(eq(transfers.status, "ready_to_ship"), at(transfers.fromLocationId))), "/inventory/transfers?status=ready_to_ship"],
    ["toReceive", can("inventory.transfer"), () => db.$count(transfers, and(eq(transfers.status, "in_transit"), at(transfers.toLocationId))), "/inventory/transfers?status=in_transit"],
    ["requests", can("inventory.transfer"), () => db.$count(transfers, and(eq(transfers.status, "requested"), at(transfers.fromLocationId))), "/inventory/transfers?status=requested"],
    ["ordersLate", can("purchasing.receive"), () => db.$count(purchaseOrders, and(open, lt(purchaseOrders.expectedDate, todayStart))), "/purchases/orders?status=open"],
    ["ordersToReceive", can("purchasing.receive"), () => db.$count(purchaseOrders, open), "/purchases/orders?status=open"],
    ["countsOpen", can("inventory.count"), () => db.$count(stockCounts, and(eq(stockCounts.status, "counting"), at(stockCounts.locationId))), "/inventory/counts?status=counting"],
    ["countsToApprove", can("inventory.approve"), () => db.$count(stockCounts, and(eq(stockCounts.status, "submitted"), at(stockCounts.locationId))), "/inventory/counts?status=submitted"],
    [
      "adjustmentsToApprove",
      can("inventory.approve"),
      () => db.$count(stockAdjustments, and(eq(stockAdjustments.status, "pending"), at(stockAdjustments.locationId))),
      "/inventory/adjustments?status=pending",
    ],
    [
      "adjustmentsWaiting",
      can("inventory.adjust") && !can("inventory.approve"),
      () =>
        db.$count(
          stockAdjustments,
          and(eq(stockAdjustments.status, "pending"), at(stockAdjustments.locationId), eq(stockAdjustments.requestedByUserId, viewer.userId)),
        ),
      "/inventory/adjustments?status=pending",
    ],
  ];
  const wanted = jobs.filter(([, allowed]) => allowed);
  const counts = await Promise.all(wanted.map(([, , read]) => read()));
  return wanted.map(([kind, , , href], index) => ({ kind, count: counts[index]!, href })).filter((item) => item.count > 0);
}

/** R2: the shortest items first, as the low stock screen sorts them, each with its picture (admin dashboard v2, D8). */
export async function lowStockRows({ viewer, locationId }: DashboardScope, limit = 8): Promise<{ rows: Array<LowStockRow & { image: string | null }>; total: number }> {
  const result = await listLowStock(lowStockQuery(locationId, "all", limit), viewer);
  const thumbs = await productThumbs(result.items.map((row) => row.productId));
  return { rows: result.items.map((row) => ({ ...row, image: thumbs.get(row.productId)?.image ?? null })), total: result.total };
}

/** How many of the shortest items the overview's running low ranks by what they sell. */
const LOW_STOCK_POOL = 40;

/**
 * The overview's running low (dashboard v4's "Today by quantity sold"): of
 * the items furthest below their reorder point, those that sold the most in
 * the period first, the shortest first among the rest.
 */
export async function lowStockBySales(scope: DashboardScope, limit = 5): Promise<{ rows: Array<LowStockRow & { image: string | null }>; total: number }> {
  const [result, units] = await Promise.all([listLowStock(lowStockQuery(scope.locationId, "all", LOW_STOCK_POOL), scope.viewer), dashboardProductUnits(scope)]);
  const rows = result.items
    .map((row, index) => ({ row, index, sold: units.get(row.productId) ?? 0 }))
    .sort((a, b) => b.sold - a.sold || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.row);
  const thumbs = await productThumbs(rows.map((row) => row.productId));
  return { rows: rows.map((row) => ({ ...row, image: thumbs.get(row.productId)?.image ?? null })), total: result.total };
}

export interface ExpiringBatch {
  id: string;
  product: string;
  number: string;
  expiry: string;
  onHand: number;
  branch: string;
  expired: boolean;
}

/** R2: batches still on a shelf that expired or expire within the horizon, soonest first. */
export async function expiringBatches(scope: DashboardScope, limit = 6): Promise<{ rows: ExpiringBatch[]; expiring: number; expired: number }> {
  const { viewer, clock, locationId } = scope;
  const [docs, counts] = await Promise.all([
    db
      .select({
        _id: stockBatches._id,
        productId: stockBatches.productId,
        variantId: stockBatches.variantId,
        locationId: stockBatches.locationId,
        number: stockBatches.number,
        expiry: stockBatches.expiry,
        onHand: stockBatches.onHand,
      })
      .from(stockBatches)
      .where(
        and(
          branchCondition(viewer.scope, locationId, stockBatches.locationId),
          gt(stockBatches.onHand, 0),
          isNotNull(stockBatches.expiry),
          lte(stockBatches.expiry, addDays(clock.today, EXPIRY_HORIZON_DAYS)),
        ),
      )
      .orderBy(asc(stockBatches.expiry), asc(stockBatches._id))
      .limit(limit),
    expiryCounts(scope),
  ]);
  const productIds = [...new Set(docs.map((doc) => doc.productId))];
  const variantIds = docs.flatMap((doc) => (doc.variantId ? [doc.variantId] : []));
  const [productRows, variantRows, branches] = await Promise.all([
    productIds.length > 0 ? db.select({ _id: products._id, name: products.name }).from(products).where(inArray(products._id, productIds)) : [],
    variantIds.length > 0
      ? db
          .select({ _id: productVariants._id, productId: productVariants.productId, name: productVariants.name })
          .from(productVariants)
          .where(inArray(productVariants._id, variantIds))
      : [],
    locationNames(docs.map((doc) => doc.locationId)),
  ]);
  const nameOf = new Map(productRows.map((product) => [product._id, product.name]));
  // A variant is named only under its own product, as the product's `variants` were.
  const variantOf = new Map(variantRows.map((variant) => [`${variant.productId}:${variant._id}`, variant.name]));
  return {
    rows: docs.map((doc) => {
      const variant = doc.variantId ? variantOf.get(`${doc.productId}:${doc.variantId}`) : undefined;
      return {
        id: doc._id,
        product: [nameOf.get(doc.productId) ?? "", variant].filter(Boolean).join(" · "),
        number: doc.number,
        // Every row read has a date: the query asks for one.
        expiry: doc.expiry!,
        onHand: doc.onHand,
        branch: branches.get(doc.locationId) ?? "",
        expired: doc.expiry! < clock.today,
      };
    }),
    ...counts,
  };
}
