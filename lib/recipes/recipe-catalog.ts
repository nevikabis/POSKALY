import { and, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products, productVariants, stockLevels, units } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { isUnitDimension, type UnitDimension } from "@/lib/restaurant/till/unit-measures";
import type { ProductKind, ProductStatus } from "@/lib/products/product-kinds";

/**
 * CG-32 (D-465): what recipes read of the catalogue: an ingredient (a stock product or one of its variants) with
 * its stock unit's measure, a unit by id, and what a unit of an ingredient costs now. Reads only, under RLS (the
 * business's own rows); inside a transaction each read waits for the one before (one client, one query at a time).
 */

/** A unit as recipes read it: its name, how quantities in it look, what it measures and its size. */
export interface RecipeUnit {
  _id: string | null;
  name: string;
  symbol: string;
  decimals: number;
  dimension: UnitDimension;
  factor: number;
}

/** A product without a unit is counted in whole pieces. */
export const PIECES: RecipeUnit = Object.freeze({ _id: null, name: "Piece", symbol: "pc", decimals: 0, dimension: "count", factor: 1 });

/** `<product>|<variant or "">`: one item. */
export function recipeItemKey(item: { productId: string; variantId?: string | null }): string {
  return `${item.productId}|${item.variantId ?? ""}`;
}

/** An ingredient as recipes read it. */
export interface IngredientItem {
  productId: string;
  variantId: string | null;
  /** "Beef / Minced" for a variant, the product's name otherwise. */
  name: string;
  sku: string | null;
  kind: ProductKind;
  status: ProductStatus;
  /** A stock product with Track stock on: what an ingredient must be. */
  holdsStock: boolean;
  /** Whether the request names the item as it now is: a variant of a product that has them, none of one that has not. */
  shapeKnown: boolean;
  unit: RecipeUnit;
  /** The catalogue's cost of a unit (the variant's, else the product's); null when none is recorded. */
  catalogueCost: number | null;
}

function knownCost(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Units by id (only the business's own). */
export async function readRecipeUnits(ids: readonly (string | null | undefined)[], executor: Executor = db): Promise<Map<string, RecipeUnit>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (wanted.length === 0) return new Map();
  const rows = await executor
    .select({ _id: units._id, name: units.name, symbol: units.symbol, decimals: units.decimals, dimension: sql<null>`null`, factor: sql<null>`null` })
    .from(units)
    .where(inArray(units._id, wanted));
  return new Map(
    rows.map((row) => [
      row._id,
      { _id: row._id, name: row.name, symbol: row.symbol, decimals: row.decimals, dimension: isUnitDimension(row.dimension) ? row.dimension : "count", factor: Number(row.factor) > 0 ? Number(row.factor) : 1 },
    ]),
  );
}

/**
 * The items these requests name, by `recipeItemKey`; a product not found (deleted, another business's) is
 * missing from the map. A request naming the wrong variant (or none of a product with variants) is answered with
 * `shapeKnown: false`.
 */
export async function readIngredientItems(
  requests: ReadonlyArray<{ productId: string; variantId?: string | null }>,
  executor: Executor = db,
): Promise<Map<string, IngredientItem>> {
  const ids = [...new Set(requests.map((request) => request.productId.toLowerCase()))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({
      _id: products._id,
      name: products.name,
      sku: products.sku,
      kind: products.kind,
      status: products.status,
      trackStock: products.trackStock,
      unitId: products.unitId,
      cost: products.cost,
    })
    .from(products)
    .where(inArray(products._id, ids));
  const variants = rows.length
    ? await executor
        .select({ _id: productVariants._id, productId: productVariants.productId, name: productVariants.name, sku: productVariants.sku, cost: productVariants.cost })
        .from(productVariants)
        .where(inArray(productVariants.productId, rows.map((row) => row._id)))
    : [];
  const unitsById = await readRecipeUnits(rows.map((row) => row.unitId), executor);
  const byProduct = new Map(rows.map((row) => [row._id, row]));
  const variantsOf = new Map<string, typeof variants>();
  for (const variant of variants) variantsOf.set(variant.productId, [...(variantsOf.get(variant.productId) ?? []), variant]);

  const items = new Map<string, IngredientItem>();
  for (const request of requests) {
    const productId = request.productId.toLowerCase();
    const variantId = request.variantId ? request.variantId.toLowerCase() : null;
    const row = byProduct.get(productId);
    if (!row) continue;
    const own = variantsOf.get(productId) ?? [];
    const variant = variantId ? own.find((entry) => entry._id === variantId) : undefined;
    const shapeKnown = own.length > 0 ? Boolean(variant) : variantId === null;
    items.set(recipeItemKey({ productId, variantId }), {
      productId,
      variantId,
      name: variant ? `${row.name} / ${variant.name}` : row.name,
      sku: variant?.sku ?? row.sku ?? null,
      kind: row.kind,
      status: row.status,
      holdsStock: row.kind === "stock" && row.trackStock !== false,
      shapeKnown,
      unit: (row.unitId ? unitsById.get(row.unitId) : undefined) ?? PIECES,
      catalogueCost: knownCost(variant?.cost) ?? knownCost(row.cost),
    });
  }
  return items;
}

/**
 * What a unit of each item costs now, by `recipeItemKey`: over the levels of these branches (`locationIds`; null:
 * every branch), the average of those that hold some, weighted by what they hold (else of every level whose average
 * is known): one branch's is its level's moving average; else the catalogue's cost; null when nothing is known (never 0).
 */
export async function currentUnitCosts(
  items: ReadonlyArray<Pick<IngredientItem, "productId" | "variantId" | "catalogueCost">>,
  options: { locationIds?: readonly string[] | null } = {},
  executor: Executor = db,
): Promise<Map<string, number | null>> {
  const ids = [...new Set(items.map((item) => item.productId))];
  const branches = options.locationIds ?? null;
  const levels =
    ids.length && (branches === null || branches.length > 0)
      ? await executor
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, avgCost: stockLevels.avgCost })
          .from(stockLevels)
          .where(and(inArray(stockLevels.productId, ids), branches ? inArray(stockLevels.locationId, [...branches]) : undefined))
      : [];
  const byItem = new Map<string, Array<{ onHand: number; avgCost: number | null }>>();
  for (const level of levels) {
    const key = recipeItemKey({ productId: level.productId, variantId: level.variantId });
    byItem.set(key, [...(byItem.get(key) ?? []), { onHand: Number(level.onHand), avgCost: knownCost(level.avgCost === null ? null : Number(level.avgCost)) }]);
  }
  const costs = new Map<string, number | null>();
  for (const item of items) {
    const key = recipeItemKey(item);
    const known = (byItem.get(key) ?? []).filter((level) => level.avgCost !== null) as Array<{ onHand: number; avgCost: number }>;
    const held = known.filter((level) => level.onHand > 0);
    let cost: number | null = null;
    if (held.length > 0) {
      const units = held.reduce((sum, level) => sum + level.onHand, 0);
      cost = held.reduce((sum, level) => sum + level.onHand * level.avgCost, 0) / units;
    } else if (known.length > 0) {
      cost = known.reduce((sum, level) => sum + level.avgCost, 0) / known.length;
    }
    costs.set(key, cost ?? item.catalogueCost);
  }
  return costs;
}
