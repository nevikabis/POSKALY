import "server-only";

import { and, asc, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { parseNumeric } from "@/lib/pg/numeric";
import { db } from "@/lib/pg/client";
import { locations, stockLevels } from "@/lib/pg/schema";

/**
 * G4 (branch scope audit): the catalogue's stock as the viewer's branches
 * hold it. `products.stock` is the cache across every branch; someone who
 * works at some branches reads the sum of theirs instead (the same figure
 * the till and Inventory show them), and the product page breaks it down
 * per branch. Read from `stock_levels`, the ledger's truth.
 */

const validIds = (ids: readonly unknown[]) => [...new Set(ids.map((id) => String(id).toLowerCase()))].filter(isValidId);

/** On hand per product, summed over `locationIds` (variants included). A product with no level is absent: 0. */
export async function stockWithin(productIds: readonly unknown[], locationIds: readonly string[]): Promise<Map<string, number>> {
  if (productIds.length === 0 || locationIds.length === 0) return new Map();
  const rows = await db
    .select({ productId: stockLevels.productId, onHand: sql<string>`sum(${stockLevels.onHand})` })
    .from(stockLevels)
    .where(and(inArray(stockLevels.productId, validIds(productIds)), inArray(stockLevels.locationId, validIds(locationIds))))
    .groupBy(stockLevels.productId);
  return new Map(rows.map((row) => [row.productId, Number(parseNumeric(row.onHand).toFixed(6))]));
}

/** The products with some stock (more than 0 summed) at `locationIds`: the "in stock" filter for a scoped viewer. */
export async function productIdsInStockWithin(locationIds: readonly string[]): Promise<string[]> {
  if (locationIds.length === 0) return [];
  const rows = await db
    .select({ productId: stockLevels.productId })
    .from(stockLevels)
    .where(inArray(stockLevels.locationId, validIds(locationIds)))
    .groupBy(stockLevels.productId)
    .having(gt(sql`sum(${stockLevels.onHand})`, 0));
  return rows.map((row) => row.productId);
}

export interface ProductBranchStock {
  locationId: string;
  name: string;
  isDefault: boolean;
  onHand: number;
  /** Per variant, in the product's order; empty for a product without variants. */
  variants: Array<{ variantId: string; name: string; onHand: number }>;
}

/**
 * One product's on hand at each active stock-holding branch the viewer works
 * at (every branch for someone unscoped), the default first. A branch that
 * never stocked it reads 0.
 */
export async function productStockByBranch(
  product: { _id: unknown; variants?: ReadonlyArray<{ _id: unknown; name: string }> },
  scope: LocationScope,
): Promise<ProductBranchStock[]> {
  const branches = await db
    .select({ _id: locations._id, name: locations.name, isDefault: locations.isDefault })
    .from(locations)
    .where(
      and(
        eq(locations.isActive, true),
        ne(locations.stocksInventory, false),
        scope.locationIds === null ? undefined : inArray(locations._id, [...scope.locationIds]),
      ),
    )
    .orderBy(desc(locations.isDefault), asc(locations.name));
  if (branches.length === 0) return [];
  const [productId] = validIds([product._id]);
  const levels = productId
    ? await db
        .select({ locationId: stockLevels.locationId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
        .from(stockLevels)
        .where(and(eq(stockLevels.productId, productId), inArray(stockLevels.locationId, branches.map((branch) => branch._id))))
    : [];
  const onHand = new Map(levels.map((level) => [`${level.locationId}:${level.variantId ?? ""}`, level.onHand]));
  const variants = product.variants ?? [];
  return branches.map((branch) => {
    const id = branch._id;
    const perVariant = variants.map((variant) => ({
      variantId: String(variant._id),
      name: variant.name,
      onHand: onHand.get(`${id}:${String(variant._id)}`) ?? 0,
    }));
    const total = variants.length > 0 ? perVariant.reduce((sum, variant) => sum + variant.onHand, 0) : (onHand.get(`${id}:`) ?? 0);
    return { locationId: id, name: branch.name, isDefault: branch.isDefault === true, onHand: Number(total.toFixed(6)), variants: perVariant };
  });
}
