import "server-only";

import { sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import type { InventoryActor } from "@/lib/inventory/inventory-actor";
import { idOf, readLocations, readStockProducts, type StockLocationRow, type StockProductRow } from "@/lib/inventory/stock-db";
import { db } from "@/lib/pg/client";
import { stockLevels } from "@/lib/pg/schema";
import { productTracksStock } from "@/lib/products/stock-policy";

/**
 * The one write to a stock level that is not a movement: the branch's own
 * reorder point (and, in stock-ledger-bins.ts, the bin). It lives beside the
 * ledger because the single-writer test allows `stock_levels` writes only in
 * `lib/inventory/stock-ledger*.ts`; it never touches `on_hand` or
 * `avg_cost`, so the ledger's sums are unaffected.
 *
 * A level that does not exist yet is created empty (0 on hand, no movement),
 * which the ledger's drift check treats as consistent.
 */

/** The product and branch a level write names, checked: a stocked item, its variant if it has any, a branch that holds stock. */
export async function checkedLevelTarget(input: {
  productId: string;
  variantId?: string | null;
  locationId: string;
}): Promise<{ product: StockProductRow; location: StockLocationRow; variantId: string | null }> {
  const [products, locations] = await Promise.all([
    isValidId(input.productId) ? readStockProducts(db, { ids: [input.productId] }) : Promise.resolve(new Map<string, StockProductRow>()),
    readLocations(db, isValidId(input.locationId) ? [input.locationId] : []),
  ]);
  const product = products.get(idOf(input.productId));
  const location = locations.get(idOf(input.locationId));
  if (!product) throw new NotFoundError("Product");
  if (!location || location.stocksInventory === false) throw new ValidationError({ locationId: ["This branch does not hold stock"] });
  if (!productTracksStock(product)) throw new ValidationError({ productId: ["This product does not hold stock"] });
  const variants = product.variants;
  const variantId = input.variantId ? idOf(input.variantId) : null;
  if ((variants.length > 0) !== Boolean(variantId) || (variantId && !variants.some((variant) => variant._id === variantId))) {
    throw new ValidationError({ variantId: [variants.length > 0 ? "Choose the variant" : "This product has no variants"] });
  }
  return { product, location, variantId };
}

/**
 * Sets one field of an item's level at a branch, creating the level empty
 * when the branch has none (Mongo's upsert with `$setOnInsert: { onHand: 0,
 * avgCost: null }`). One statement: two requests at once both land, the
 * later one's value kept.
 */
export async function upsertLevelField(
  item: { productId: string; variantId: string | null; locationId: string },
  field: { bin: string | null } | { reorderLevel: number | null },
): Promise<void> {
  const now = new Date();
  const set = "bin" in field ? sql`bin = excluded.bin` : sql`reorder_level = excluded.reorder_level`;
  await db.execute(sql`
    insert into ${stockLevels} (id, product_id, variant_id, location_id, on_hand, avg_cost, reorder_level, bin, created_at, updated_at)
    values (${newId()}, ${item.productId}, ${item.variantId}, ${item.locationId}, 0, null,
      ${"reorderLevel" in field ? field.reorderLevel : null}::numeric, ${"bin" in field ? field.bin : null}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    on conflict on constraint stock_levels_item_key do update set ${set}, updated_at = excluded.updated_at`);
}

export async function setStockLevelReorderPoint(
  input: { productId: string; variantId?: string | null; locationId: string; reorderLevel: number | null },
  actor: InventoryActor,
): Promise<{ productId: string; variantId: string | null; locationId: string; reorderLevel: number | null }> {
  assertLocationAccess(actor.scope, input.locationId);
  const { product, location, variantId } = await checkedLevelTarget(input);

  await upsertLevelField({ productId: product._id, variantId, locationId: location._id }, { reorderLevel: input.reorderLevel });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "inventory",
    resourceId: input.productId,
    resourceName: product.name,
    changes: { summary: `Reorder point at ${location.name}: ${input.reorderLevel ?? "default"}`, after: { reorderLevel: input.reorderLevel, variantId, locationId: input.locationId } },
  });
  return { productId: input.productId, variantId, locationId: input.locationId, reorderLevel: input.reorderLevel };
}
