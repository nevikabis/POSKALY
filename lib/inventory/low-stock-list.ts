import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { canAccessLocation } from "@/lib/access/scope";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import type { LowStockQuery } from "@/lib/inventory/inventory-schemas";
import { idOf, locationNames, stockFilterSql } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { stockStatusOf, type LowStockFilter, type StockStatus } from "@/lib/inventory/stock-status";
import { incomingStock } from "@/lib/inventory/transfers";
import { db } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { incomingFromPurchaseOrders } from "@/lib/purchasing/purchase-orders";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The low-stock list: every stocked item at or below the reorder point that
 * applies at its branch — the level's own, then the variant's, then the
 * product's, then Settings → Inventory (`effectiveReorderPoint`). The same
 * decision the alert makes when a sale takes a level across it
 * (lib/inventory/low-stock.ts), so the list is what the bell announced.
 *
 * It lists levels, not the catalogue: an item a branch has never stocked has
 * no level and is not "low" there. Draft and archived products are left out.
 */

export interface LowStockRow {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  locationId: string;
  locationName: string;
  onHand: number;
  reorderPoint: number;
  /** Low, out or below zero: the inventory list's badge. */
  status: StockStatus;
  /** Units to bring it back to the reorder point. */
  shortfall: number;
  /** Already on their way to this branch (G10): shipped on a transfer, or ordered from a supplier and not yet received. */
  incoming: number;
  /** What is left to order once the incoming units land: the shortfall less them, never below 0. */
  toOrder: number;
  defaultSupplierId: string | null;
}

type RawLow = {
  product_id: string;
  variant_id: string | null;
  location_id: string;
  on_hand: string;
  reorder_point: string;
  product_name: string;
  variant_name: string | null;
  sku: string | null;
  default_supplier_id: string | null;
};

/** The list's filters, which the report and Draft purchase orders read the same way. */
export type LowStockFilters = { search?: string; location?: string; status?: LowStockFilter };

/**
 * The low levels the filters give, as a subquery `low` with the columns of
 * `RawLow` plus `id` (the level's) and `gap`; null when the viewer may not
 * see the branch asked for.
 */
async function lowStockSource(query: LowStockFilters, viewer: InventoryViewer): Promise<SQL | null> {
  if (query.location && !canAccessLocation(viewer.scope, query.location)) return null;
  const threshold = normalizeInventorySettings((await getSettingsLean()).inventory).lowStockThreshold;

  const conditions: SQL[] = [sql`p.kind = 'stock'`, sql`p.track_stock`, sql`p.status = 'active'`];
  const ids = viewer.scope.locationIds;
  if (ids !== null) conditions.push(ids.length ? sql`l.location_id in (${sql.join(ids.map((id) => sql`${idOf(id)}`), sql`, `)})` : sql`false`);
  if (query.location) conditions.push(sql`l.location_id = ${idOf(query.location)}`);
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(
      sql`(p.name ilike ${pattern} or p.sku ilike ${pattern} or v.name ilike ${pattern} or v.sku ilike ${pattern} or p.barcode ilike ${pattern} or v.barcode ilike ${pattern})`,
    );
  }
  const point = sql`coalesce(l.reorder_level, v.reorder_level, p.reorder_level, ${threshold}::numeric)`;
  const status = stockFilterSql(query.status ?? "all", sql`l.on_hand`, point);

  return sql`(
    select l.id, l.product_id, l.variant_id, l.location_id, l.on_hand, ${point} as reorder_point,
      l.on_hand - ${point} as gap,
      p.name as product_name, v.name as variant_name, coalesce(v.sku, p.sku) as sku, p.default_supplier_id
    from stock_levels l
    join products p on p.id = l.product_id
    left join product_variants v on v.id = l.variant_id and v.product_id = l.product_id
    where ${sql.join(conditions, sql` and `)} and l.on_hand <= ${point} ${status ? sql`and ${status}` : sql``}
  ) as low`;
}

export async function listLowStock(query: LowStockQuery, viewer: InventoryViewer): Promise<ListResult<LowStockRow>> {
  const source = await lowStockSource(query, viewer);
  if (!source) return listResult([], query.page, query.limit, 0);

  const [page, counted] = await Promise.all([
    db.execute<RawLow>(sql`
      select * from ${source}
      order by gap asc, product_name collate "C" asc, id collate "C" asc
      offset ${(query.page - 1) * query.limit} limit ${query.limit}`),
    db.execute<{ count: number }>(sql`select count(*)::int as count from ${source}`),
  ]);
  return listResult(await toRows(page.rows), query.page, query.limit, counted.rows[0]?.count ?? 0);
}

const itemAt = (row: { productId: string; variantId: string | null; locationId: string }) => `${row.productId}|${row.variantId ?? ""}|${row.locationId}`;

/** Units on their way to each row's own branch: shipped transfers and open purchase orders, by `itemAt`. */
async function incomingAt(rows: readonly RawLow[]): Promise<Map<string, number>> {
  const byLocation = new Map<string, Array<{ productId: string; variantId: string | null }>>();
  for (const row of rows) {
    const items = byLocation.get(row.location_id) ?? [];
    items.push({ productId: row.product_id, variantId: row.variant_id ?? null });
    byLocation.set(row.location_id, items);
  }
  const incoming = new Map<string, number>();
  for (const [locationId, items] of byLocation) {
    const [inTransit, onOrder] = await Promise.all([incomingStock(items, [locationId]), incomingFromPurchaseOrders(items, [locationId])]);
    for (const item of items) {
      const key = `${item.productId}|${item.variantId ?? ""}`;
      incoming.set(`${key}|${locationId}`, roundQuantity((inTransit.get(key) ?? 0) + (onOrder.get(key) ?? 0)));
    }
  }
  return incoming;
}

async function toRows(rows: readonly RawLow[]): Promise<LowStockRow[]> {
  const [names, incoming] = await Promise.all([locationNames(rows.map((row) => row.location_id)), incomingAt(rows)]);
  return rows.map((raw): LowStockRow => {
    const row = {
      productId: raw.product_id,
      variantId: raw.variant_id ?? null,
      locationId: raw.location_id,
      onHand: parseNumeric(raw.on_hand),
      reorderPoint: parseNumeric(raw.reorder_point),
    };
    const shortfall = Math.max(0, roundQuantity(row.reorderPoint - row.onHand));
    const coming = incoming.get(itemAt(row)) ?? 0;
    return {
      productId: row.productId,
      variantId: row.variantId,
      productName: raw.product_name,
      ...(raw.variant_name ? { variantName: raw.variant_name } : {}),
      ...(raw.sku ? { sku: raw.sku } : {}),
      locationId: row.locationId,
      locationName: names.get(row.locationId) ?? "",
      onHand: row.onHand,
      reorderPoint: row.reorderPoint,
      status: stockStatusOf(row.onHand, row.reorderPoint),
      shortfall,
      incoming: coming,
      toOrder: Math.max(0, roundQuantity(shortfall - coming)),
      defaultSupplierId: raw.default_supplier_id ?? null,
    };
  });
}

/** The most items one "Draft purchase orders" reads: past it, narrow the list by branch or search first. */
export const LOW_STOCK_ORDER_MAX_ITEMS = 2_000;

/**
 * Every low-stock row the list's filters give (not one page), each with what is left to order —
 * the input of `draftLowStockOrders` (lib/inventory/low-stock-orders.ts).
 */
export async function lowStockToOrder(query: LowStockFilters, viewer: InventoryViewer): Promise<LowStockRow[]> {
  const source = await lowStockSource(query, viewer);
  if (!source) return [];
  const rows = await db.execute<RawLow>(sql`
    select * from ${source}
    order by product_name collate "C" asc, id collate "C" asc
    limit ${LOW_STOCK_ORDER_MAX_ITEMS}`);
  return toRows(rows.rows);
}

/** How many levels are low in the viewer's branches (the dashboard tile, the nav badge). */
export async function countLowStock(viewer: InventoryViewer): Promise<number> {
  const source = await lowStockSource({}, viewer);
  if (!source) return 0;
  const counted = await db.execute<{ count: number }>(sql`select count(*)::int as count from ${source}`);
  return counted.rows[0]?.count ?? 0;
}
