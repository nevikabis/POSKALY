import "server-only";

import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import { lowStockToOrder, type LowStockFilters } from "@/lib/inventory/low-stock-list";
import { locationNames, readStockProducts } from "@/lib/inventory/stock-db";
import { isKnownCost, roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { purchaseOrderLines, purchaseOrders, stockLevels, suppliers } from "@/lib/pg/schema";
import { resolveItemCost } from "@/lib/products/item-cost";
import type { PurchasingActor } from "@/lib/purchasing/purchasing-actor";
import { createPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { CreatePurchaseOrderSchema, MAX_PURCHASE_LINES } from "@/lib/purchasing/purchasing-schemas";

/**
 * Inventory → Low stock → Draft purchase orders (G10): one draft purchase
 * order per supplier and branch for every item at or below its reorder point
 * whose product names a default supplier, for what is left to order once the
 * units already on their way land, rounded up to the item's unit.
 *
 * A line is priced at the item's own cost, else the branch's average, else 0
 * for the purchaser to fill in: the drafts are theirs to check and send, and
 * nothing is sent from here. An item without a default supplier is counted,
 * not ordered.
 *
 * Units already on a draft purchase order for the item at that branch (any
 * supplier) come off what is left to order, so pressing it again another day
 * never orders twice. The caller's key, with each order's supplier, branch
 * and part, keys each draft (purchasing's own `requestKey`), so a retried
 * request whose answer was lost is answered with the same drafts.
 */

export interface LowStockOrdersResult {
  orders: Array<{ id: string; number: string; supplierName: string; locationName: string; lines: number }>;
  /** Items left out: their product names no default supplier. */
  withoutSupplier: number;
  /** Items left out: a draft purchase order for their branch already holds what is left to order. */
  onDrafts: number;
  /** Supplier and branch pairs whose draft was refused, and why (a supplier switched off, a branch the purchaser does not order for). */
  failed: Array<{ supplierName: string; locationName: string; reason: string }>;
}

const NOTE = "Drafted from Inventory → Low stock";

/** Up to the unit's grid: 2.3 pieces is 3 to order, 1.2345 kg is 1.235. */
function roundUp(quantity: number, decimals: number): number {
  const factor = 10 ** Math.max(0, Math.min(6, Math.trunc(decimals)));
  return Math.ceil(roundQuantity(quantity * factor)) / factor;
}

const keyOf = (productId: string, variantId: string | null, locationId?: string) => `${productId}|${variantId ?? ""}${locationId ? `|${locationId}` : ""}`;

export async function draftLowStockOrders(
  query: LowStockFilters,
  viewer: InventoryViewer,
  actor: PurchasingActor,
  requestKey: string,
): Promise<LowStockOrdersResult> {
  const rows = (await lowStockToOrder(query, viewer)).filter((row) => row.toOrder > 0);
  const withSupplier = rows.filter((row) => row.defaultSupplierId);
  const withoutSupplier = rows.length - withSupplier.length;
  if (withSupplier.length === 0) return { orders: [], withoutSupplier, onDrafts: 0, failed: [] };

  // What drafts already hold for the item at the branch, whichever supplier they are for.
  const drafts = await db
    .select({
      locationId: purchaseOrders.locationId,
      productId: purchaseOrderLines.productId,
      variantId: purchaseOrderLines.variantId,
      quantity: purchaseOrderLines.quantity,
    })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders._id, purchaseOrderLines.purchaseOrderId))
    .where(
      and(
        eq(purchaseOrders.status, "draft"),
        inArray(purchaseOrders.locationId, [...new Set(withSupplier.map((row) => row.locationId))]),
        inArray(purchaseOrderLines.productId, [...new Set(withSupplier.map((row) => row.productId))]),
      ),
    );
  const drafted = new Map<string, number>();
  for (const line of drafts) {
    const key = keyOf(line.productId, line.variantId ?? null, line.locationId);
    drafted.set(key, roundQuantity((drafted.get(key) ?? 0) + line.quantity));
  }
  const orderable = withSupplier.flatMap((row) => {
    const left = roundQuantity(row.toOrder - (drafted.get(keyOf(row.productId, row.variantId, row.locationId)) ?? 0));
    return left > 0 ? [{ ...row, toOrder: left }] : [];
  });
  const onDrafts = withSupplier.length - orderable.length;
  if (orderable.length === 0) return { orders: [], withoutSupplier, onDrafts, failed: [] };

  const productIds = [...new Set(orderable.map((row) => row.productId))];
  const locationIds = [...new Set(orderable.map((row) => row.locationId))];
  const [productById, levels, supplierRows, locationName] = await Promise.all([
    readStockProducts(db, { ids: productIds }),
    db
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, avgCost: stockLevels.avgCost })
      .from(stockLevels)
      .where(and(inArray(stockLevels.productId, productIds), inArray(stockLevels.locationId, locationIds))),
    db
      .select({ _id: suppliers._id, name: suppliers.name })
      .from(suppliers)
      .where(inArray(suppliers._id, [...new Set(orderable.map((row) => row.defaultSupplierId as string))])),
    locationNames(locationIds),
  ]);
  const averageAt = new Map(
    levels.filter((level) => isKnownCost(level.avgCost)).map((level) => [keyOf(level.productId, level.variantId ?? null, level.locationId), level.avgCost as number]),
  );
  const supplierName = new Map(supplierRows.map((supplier) => [supplier._id, supplier.name]));

  // One draft per supplier and branch, in parts of the most lines an order holds.
  const groups = new Map<string, { supplierId: string; locationId: string; lines: Array<{ productId: string; variantId: string | null; quantity: number; unitCost: number }> }>();
  for (const row of orderable) {
    const product = productById.get(row.productId);
    const decimals = product?.unit?.decimals ?? 0;
    const cost = resolveItemCost({ product, variantId: row.variantId }) ?? averageAt.get(keyOf(row.productId, row.variantId, row.locationId)) ?? 0;
    const group = `${row.defaultSupplierId}|${row.locationId}`;
    const entry = groups.get(group) ?? { supplierId: row.defaultSupplierId as string, locationId: row.locationId, lines: [] };
    entry.lines.push({ productId: row.productId, variantId: row.variantId, quantity: roundUp(row.toOrder, decimals), unitCost: cost });
    groups.set(group, entry);
  }

  const result: LowStockOrdersResult = { orders: [], withoutSupplier, onDrafts, failed: [] };
  for (const { supplierId, locationId, lines } of groups.values()) {
    for (let start = 0, part = 0; start < lines.length; start += MAX_PURCHASE_LINES, part += 1) {
      const slice = lines.slice(start, start + MAX_PURCHASE_LINES);
      const key = createHash("sha256").update(`${requestKey}|${supplierId}|${locationId}|${part}`).digest("hex").slice(0, 40);
      try {
        const order = await createPurchaseOrder(
          {
            ...CreatePurchaseOrderSchema.parse({ supplierId, locationId, note: NOTE, lines: slice, send: false }),
            requestKey: `${actor.userId}:low-stock:${key}`,
          },
          actor,
        );
        result.orders.push({ id: order.id, number: order.number, supplierName: order.supplier.name, locationName: order.location.name, lines: slice.length });
      } catch (error) {
        // A refused field says why in its own words; the error's message is only "Validation failed".
        const fields = (error as { errors?: Record<string, string[]> }).errors;
        const said = fields ? Object.values(fields).flat()[0] : undefined;
        result.failed.push({
          supplierName: supplierName.get(supplierId) ?? "",
          locationName: locationName.get(locationId) ?? "",
          reason: said ?? (error instanceof Error ? error.message : "The order was refused"),
        });
      }
    }
  }
  return result;
}
