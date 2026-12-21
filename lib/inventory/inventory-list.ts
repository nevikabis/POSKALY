import "server-only";

import { inArray, sql, type SQL } from "drizzle-orm";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { canAccessLocation } from "@/lib/access/scope";
import type { BarcodeFormat, BarcodeSource } from "@/lib/barcode/standards";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import type { InventoryListQuery } from "@/lib/inventory/inventory-schemas";
import { activeStockLocationRows, idOf, inScope, naturalSortKey, stockFilterSql } from "@/lib/inventory/stock-db";
import { stockStatusOf, type StockStatus } from "@/lib/inventory/stock-status";
import { committedStock, incomingStock } from "@/lib/inventory/transfers";
import { db } from "@/lib/pg/client";
import { parseNumeric, parseNumericOrNull } from "@/lib/pg/numeric";
import { locations, units } from "@/lib/pg/schema";
import { incomingFromPurchaseOrders } from "@/lib/purchasing/purchase-orders";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The inventory list: one row per sellable item (a product, or each of its
 * variants) with the units on hand at the selected branch, or across the
 * branches the viewer may see (main-app's `fetchInventoryList`, rebuilt on
 * the stock levels).
 *
 * Shared by `GET /api/inventory` and the page's server component, so the
 * endpoint and the rendered page read a query string the same way.
 *
 * "Available" is the on-hand figure: a cart or a sale held at the till
 * takes stock when it is rung up, not before (a held sale lives in the
 * till's browser). Beside it, `committed` is what transfers ready to ship
 * from the branch have promised away (G5), shown, never taken off.
 *
 * One statement: the products joined to their variants (a product without
 * variants is one row, one with variants a row per variant, as Mongo's
 * `$unwind` gave them), each row's levels summed, the filters, the sort and
 * the page.
 */

export interface InventoryRow {
  /** `<productId>-<variantId|main>`: the table's key. */
  id: string;
  productId: string;
  productName: string;
  productImage: string | null;
  variantId: string | null;
  variantName: string | null;
  sku: string;
  barcode: string;
  barcodeFormat?: BarcodeFormat;
  barcodeSource?: BarcodeSource;
  price: number;
  /** On hand across the shown branches (may be negative: the till oversold). */
  available: number;
  status: StockStatus;
  /** Where "low" starts for this row. */
  reorderPoint: number;
  /** Where it sits at the shown branch ("" with none, or across branches). */
  bin?: string;
  allowsOversell: boolean;
  unit: { symbol: string; decimals: number } | null;
  /** Per branch, for the rows' breakdown. */
  locations: Array<{ locationId: string; locationName: string; onHand: number }>;
  /** Shipped to the shown branch and not yet received (open transfers). */
  incoming: number;
  /** On a transfer ready to ship from the shown branch(es), not shipped yet (G5): still in `available`, promised away. */
  committed: number;
  /** Only with `products.view_cost`. */
  avgCost?: number | null;
  value?: number;
}

export interface InventoryLocationOption {
  _id: string;
  name: string;
  isDefault?: boolean;
}

export interface InventoryListResult extends ListResult<InventoryRow> {
  locations: InventoryLocationOption[];
}

type RawRow = {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  product_image: string | null;
  variant_name: string | null;
  sku: string;
  barcode: string;
  barcode_format: BarcodeFormat | null;
  barcode_source: BarcodeSource | null;
  price: string;
  allows_oversell: boolean;
  unit_id: string | null;
  on_hand: string;
  reorder_point: string;
  bin: string;
  value: string;
  valued_units: string;
  levels: Array<{ locationId: string; onHand: number }>;
  total: number;
};

/** The sort column each `sortBy` names, as the row CTE calls it. */
const SORT_FIELDS: Record<string, string> = {
  productName: "product_name",
  sku: "sku",
  barcode: "barcode",
  available: "on_hand",
  bin: "bin",
};
/** These sorted with MongoDB's collation (case ignored, numbers as numbers): the tie-breaking name too. */
const STRING_SORTS = new Set(["productName", "sku", "barcode", "bin"]);

export async function activeStockLocations(viewer: InventoryViewer): Promise<InventoryLocationOption[]> {
  const rows = await activeStockLocationRows(inScope(viewer.scope, locations._id));
  return rows.map((location) => ({ _id: location._id, name: location.name, isDefault: location.isDefault }));
}

/** Every branch that holds stock, whoever is asking: the destinations a transfer may name. */
export async function allStockLocations(): Promise<InventoryLocationOption[]> {
  const rows = await activeStockLocationRows();
  return rows.map((location) => ({ _id: location._id, name: location.name, isDefault: location.isDefault }));
}

function emptyResult(query: InventoryListQuery, locations: InventoryLocationOption[]): InventoryListResult {
  return { ...listResult<InventoryRow>([], query.page, query.limit, 0), locations };
}

/** `variant.name || <option values joined with " / ">`: what the list calls a variant. */
const VARIANT_NAME = sql.raw(`coalesce(nullif(v.name, ''), (
  select coalesce(string_agg(coalesce(o.value->>'value', ''), ' / ' order by o.place), '')
  from jsonb_array_elements(case when jsonb_typeof(v.option_values) = 'array' then v.option_values else '[]'::jsonb end) with ordinality as o(value, place)
))`);

export async function fetchInventoryList(query: InventoryListQuery, viewer: InventoryViewer): Promise<InventoryListResult> {
  const locationOptions = await activeStockLocations(viewer);

  if (query.location && !canAccessLocation(viewer.scope, query.location)) return emptyResult(query, locationOptions);
  const stockedAt: string[] | null = query.location ? [idOf(query.location)] : viewer.scope.locationIds ? viewer.scope.locationIds.map(idOf) : null;
  const single = Boolean(query.location);
  const threshold = normalizeInventorySettings((await getSettingsLean()).inventory).lowStockThreshold;

  const pattern = query.search ? likeContains(query.search) : null;
  // The product kept when it or one of its variants matched; then the rows that matched themselves.
  const productSearch = pattern
    ? sql`and (p.name ilike ${pattern} or p.sku ilike ${pattern} or p.barcode ilike ${pattern}
        or exists (select 1 from product_variants pv where pv.product_id = p.id and (pv.sku ilike ${pattern} or pv.barcode ilike ${pattern} or pv.name ilike ${pattern})))`
    : sql``;
  const rowSearch = pattern
    ? sql`and (r.product_name ilike ${pattern} or r.product_sku ilike ${pattern} or r.product_barcode ilike ${pattern}
        or r.sku ilike ${pattern} or r.barcode ilike ${pattern} or r.variant_name ilike ${pattern})`
    : sql``;
  const levelsAt = stockedAt ? sql`and l.location_id in (${stockedAt.length ? sql.join(stockedAt.map((id) => sql`${id}`), sql`, `) : sql`null`})` : sql``;

  const conditions: SQL[] = [];
  const stockFilter = stockFilterSql(query.stockLevel, sql`r.on_hand`, sql`r.reorder_point`);
  if (stockFilter) conditions.push(stockFilter);
  if (query.barcodeStatus === "withBarcode") conditions.push(sql`length(trim(r.barcode)) > 0`);
  else if (query.barcodeStatus === "withoutBarcode") conditions.push(sql`length(trim(r.barcode)) = 0`);
  const rowFilter = conditions.length ? sql`and ${sql.join(conditions, sql` and `)}` : sql``;

  const sortField = query.sortBy ? SORT_FIELDS[query.sortBy] : undefined;
  const direction = sql.raw(query.sortOrder === "desc" ? "desc" : "asc");
  const collated = Boolean(query.sortBy && STRING_SORTS.has(query.sortBy));
  const order = sql.join(
    [
      ...(sortField
        ? [collated ? sql`${naturalSortKey(sql.raw(`r.${sortField}`))} ${direction}` : sql`${sql.raw(`r.${sortField}`)} ${direction}`]
        : []),
      collated ? sql`${naturalSortKey(sql`r.product_name`)} asc` : sql`r.product_name collate "C" asc`,
      sql`r.product_id collate "C" asc`,
      sql`r.variant_index asc nulls first`,
    ],
    sql`, `,
  );

  const result = await db.execute<RawRow>(sql`
    with items as (
      select
        p.id as product_id,
        v.id as variant_id,
        p.name as product_name,
        p.sku as product_sku,
        p.barcode as product_barcode,
        coalesce(nullif(p.media->0->>'url', ''), nullif(p.images[1], '')) as product_image,
        case when v.id is null then null else ${VARIANT_NAME} end as variant_name,
        coalesce(nullif(v.sku, ''), nullif(p.sku, ''), '') as sku,
        coalesce(nullif(v.barcode, ''), nullif(p.barcode, ''), '') as barcode,
        coalesce(nullif(v.barcode_format, ''), nullif(p.barcode_format, '')) as barcode_format,
        coalesce(nullif(v.barcode_source, ''), nullif(p.barcode_source, '')) as barcode_source,
        coalesce(v.price, p.price, 0) as price,
        p.unit_id,
        p.allow_negative = true as allows_oversell,
        coalesce(v.reorder_level, p.reorder_level) as row_reorder,
        v.position as variant_index
      from products p
      left join product_variants v on v.product_id = p.id
      where p.kind = 'stock' and p.track_stock and p.status <> 'archived' ${productSearch}
    ),
    item_rows as (
      select
        i.*,
        coalesce(s.on_hand, 0) as on_hand,
        coalesce(s.valued_units, 0) as valued_units,
        coalesce(s.value, 0) as value,
        ${single ? sql`coalesce(s.reorder_level, i.row_reorder, ${threshold}::numeric)` : sql`coalesce(i.row_reorder, ${threshold}::numeric)`} as reorder_point,
        ${single ? sql`coalesce(s.bin, '')` : sql`''`} as bin,
        coalesce(s.levels, '[]'::json) as levels
      from items i
      left join lateral (
        select
          sum(l.on_hand) as on_hand,
          -- Units that count toward value: positive stock at a known cost.
          sum(case when l.on_hand > 0 and l.avg_cost is not null then l.on_hand else 0 end) as valued_units,
          sum(case when l.on_hand > 0 and l.avg_cost is not null then l.on_hand * l.avg_cost else 0 end) as value,
          -- With one branch chosen there is one level at most: its reorder point and bin.
          (array_agg(l.reorder_level))[1] as reorder_level,
          (array_agg(l.bin))[1] as bin,
          json_agg(json_build_object('locationId', l.location_id, 'onHand', l.on_hand)) as levels
        from stock_levels l
        where l.product_id = i.product_id and l.variant_id is not distinct from i.variant_id ${levelsAt}
      ) s on true
    )
    select r.*, (count(*) over ())::int as total
    from item_rows r
    where true ${rowSearch} ${rowFilter}
    order by ${order}
    offset ${(query.page - 1) * query.limit}
    limit ${query.limit}
  `);
  const rows = result.rows;
  let total = rows[0]?.total ?? 0;
  if (rows.length === 0 && query.page > 1) {
    // A page past the end: the count is still the list's.
    const counted = await db.execute<{ total: number }>(sql`
      with items as (
        select p.id as product_id, v.id as variant_id, p.name as product_name, p.sku as product_sku, p.barcode as product_barcode,
          case when v.id is null then null else ${VARIANT_NAME} end as variant_name,
          coalesce(nullif(v.sku, ''), nullif(p.sku, ''), '') as sku,
          coalesce(nullif(v.barcode, ''), nullif(p.barcode, ''), '') as barcode,
          coalesce(v.reorder_level, p.reorder_level) as row_reorder
        from products p left join product_variants v on v.product_id = p.id
        where p.kind = 'stock' and p.track_stock and p.status <> 'archived' ${productSearch}
      ),
      item_rows as (
        select i.*, coalesce(s.on_hand, 0) as on_hand,
          ${single ? sql`coalesce(s.reorder_level, i.row_reorder, ${threshold}::numeric)` : sql`coalesce(i.row_reorder, ${threshold}::numeric)`} as reorder_point
        from items i
        left join lateral (
          select sum(l.on_hand) as on_hand, (array_agg(l.reorder_level))[1] as reorder_level
          from stock_levels l where l.product_id = i.product_id and l.variant_id is not distinct from i.variant_id ${levelsAt}
        ) s on true
      )
      select count(*)::int as total from item_rows r where true ${rowSearch} ${rowFilter}
    `);
    total = counted.rows[0]?.total ?? 0;
  }

  const nameOf = new Map(locationOptions.map((location) => [location._id, location.name]));
  const unitIds = [...new Set(rows.map((row) => row.unit_id).filter((id): id is string => Boolean(id)))];
  const unitById = unitIds.length
    ? new Map(
        (await db.select({ _id: units._id, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, unitIds))).map((unit) => [
          unit._id,
          unit,
        ]),
      )
    : new Map<string, { symbol: string; decimals: number }>();

  // Units on their way to the shown branch(es): shipped on a transfer, or ordered from a supplier (P1), not yet received.
  const shown = rows.map((row) => ({ productId: row.product_id, variantId: row.variant_id ?? null }));
  const [inTransit, onOrder, promised] = await Promise.all([
    incomingStock(shown, stockedAt),
    incomingFromPurchaseOrders(shown, stockedAt),
    committedStock(shown, stockedAt),
  ]);
  const incoming = new Map(inTransit);
  for (const [key, ordered] of onOrder) incoming.set(key, Math.round(((incoming.get(key) ?? 0) + ordered) * 1e6) / 1e6);

  const items: InventoryRow[] = rows.map((row) => {
    const unit = row.unit_id ? unitById.get(row.unit_id) : undefined;
    const onHand = parseNumeric(row.on_hand);
    const available = Math.round(onHand * 1e6) / 1e6;
    const reorderPoint = parseNumeric(row.reorder_point);
    const valuedUnits = parseNumeric(row.valued_units);
    const value = parseNumeric(row.value);
    return {
      id: `${row.product_id}-${row.variant_id ?? "main"}`,
      productId: row.product_id,
      productName: row.product_name,
      productImage: row.product_image ?? null,
      variantId: row.variant_id ?? null,
      variantName: row.variant_name ?? null,
      sku: row.sku,
      barcode: row.barcode,
      ...(row.barcode_format ? { barcodeFormat: row.barcode_format } : {}),
      ...(row.barcode_source ? { barcodeSource: row.barcode_source } : {}),
      price: parseNumericOrNull(row.price) ?? 0,
      available,
      status: stockStatusOf(available, reorderPoint),
      reorderPoint,
      bin: row.bin ?? "",
      allowsOversell: row.allows_oversell,
      unit: unit ? { symbol: unit.symbol, decimals: unit.decimals } : null,
      locations: (row.levels ?? [])
        .map((level) => ({ locationId: level.locationId, onHand: parseNumeric(level.onHand) }))
        .filter((level) => level.onHand !== 0)
        .map((level) => ({ locationId: level.locationId, locationName: nameOf.get(level.locationId) ?? "", onHand: level.onHand }))
        .sort((a, b) => a.locationName.localeCompare(b.locationName)),
      incoming: incoming.get(`${row.product_id}|${row.variant_id ?? ""}`) ?? 0,
      committed: promised.get(`${row.product_id}|${row.variant_id ?? ""}`) ?? 0,
      ...(viewer.canViewCost
        ? {
            avgCost: valuedUnits > 0 ? Math.round((value / valuedUnits) * 1e6) / 1e6 : null,
            // Only when some stock has a known cost: unknown is not 0.
            ...(valuedUnits > 0 ? { value: Math.round(value * 100) / 100 } : {}),
          }
        : {}),
    };
  });

  return { ...listResult(items, query.page, query.limit, total), locations: locationOptions };
}
