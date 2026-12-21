import "server-only";

import { and, asc, desc, eq, exists, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { likeContains } from "@/lib/api/validate";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import { startsWithText } from "@/lib/catalog/db-helpers";
import { idOf } from "@/lib/inventory/stock-db";
import { db } from "@/lib/pg/client";
import { products, productVariants, stockLevels } from "@/lib/pg/schema";
import { readSellableItems } from "@/lib/products/product-read";
import { loadProducts } from "@/lib/products/product-record";
import { productTracksStock } from "@/lib/products/stock-policy";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import type { PurchasableItemsQuery } from "@/lib/purchasing/purchasing-schemas";
import { loadTaxTables } from "@/lib/tax/tax-data";
import { effectiveRate, fractionToPercent } from "@/lib/tax/tax-groups";
// Posmic CG-37 (D-490): the packs an item is bought in (a carton of 24), and a pack's barcode finds its item.
import { buyPacksOf, type BuyPack } from "@/lib/pack-units/pack-unit-catalog";
import { productUnits } from "@/lib/pg/schema";

/**
 * The item picker of the purchase forms: products that hold stock (a service
 * is billed as a charge), each variant its own row, with the unit it is
 * bought in, its own cost, the tax group it carries at the branch, and what
 * the branch holds now. By name, SKU prefix or barcode.
 */

export interface PurchasableItemRow {
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  barcode?: string;
  unit: { name: string; symbol: string; decimals: number };
  /** The item's own cost; absent when it has none. */
  unitCost?: number;
  taxGroup: { id: string; name: string; rate: number } | null;
  onHand: number;
  defaultSupplierId: string | null;
  /** G11: received with a batch number and expiry. */
  trackBatches: boolean;
  /** The item's shelf life in days: a made day fills the expiry on the receive form. */
  shelfLifeDays?: number;
  /** Posmic CG-37 (D-490): the packs it is bought in, the default first; absent: none. */
  packs?: BuyPack[];
  /** Posmic CG-37 (D-490): the search was this pack's barcode: a line starts in it. */
  scannedPackId?: string;
}

export async function searchPurchasableItems(query: PurchasableItemsQuery, viewer: PurchasingViewer): Promise<PurchasableItemRow[]> {
  // A branch out of the viewer's scope reads as no branch: no stock figure, the business's tax defaults.
  const locationId =
    query.locationId && (viewer.scope.locationIds === null || viewer.scope.locationIds.includes(query.locationId)) ? query.locationId : undefined;
  const term = query.search.trim();
  const code = normalizeLookupCode(term);
  const variantHit = code
    ? exists(
        db
          .select({ one: sql`1` })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.productId, products._id),
              or(startsWithText(productVariants.skuNormalized, code), eq(productVariants.barcodeNormalized, code)),
            ),
          ),
      )
    : undefined;
  const found = await db
    .select({ _id: products._id })
    .from(products)
    .where(
      and(
        ne(products.status, "archived"),
        term
          ? or(
              ilike(products.name, likeContains(term)),
              ...(code
                ? [
                    startsWithText(products.skuNormalized, code),
                    eq(products.barcodeNormalized, code),
                    variantHit,
                    exists(db.select({ one: sql`1` }).from(productUnits).where(and(eq(productUnits.productId, products._id), eq(productUnits.barcodeNormalized, code)))),
                  ]
                : []),
            )
          : undefined,
      ),
    )
    // By name, as typed (Mongo's binary order), or the latest changed first.
    .orderBy(...(term ? [sql`${products.name} collate "C"`, asc(products._id)] : [desc(products.updatedAt), desc(products._id)]))
    .limit(query.limit * 2);
  const byId = new Map((await loadProducts(found.map((row) => row._id))).map((product) => [product._id, product]));
  const matched = found.map((row) => byId.get(row._id)).filter((product) => product !== undefined);

  const requests: Array<{ productId: string; variantId: string | null }> = [];
  for (const product of matched.filter((entry) => productTracksStock(entry))) {
    const variants = product.variants ?? [];
    if (variants.length === 0) {
      requests.push({ productId: String(product._id), variantId: null });
      continue;
    }
    const codeHit = code ? variants.filter((variant) => variant.barcodeNormalized === code || (variant.skuNormalized ?? "").startsWith(code)) : [];
    for (const variant of codeHit.length > 0 ? codeHit : variants) requests.push({ productId: String(product._id), variantId: String(variant._id) });
  }
  return purchasableRowsOf(requests.slice(0, query.limit), matched, locationId, code);
}

/** BT port wave 1 (posmic, fashion): the picker's rows of some items of products already loaded (every variant of a style), the branch's stock beside each. */
export async function purchasableRowsOf(
  chosen: Array<{ productId: string; variantId: string | null }>,
  matched: ReadonlyArray<Awaited<ReturnType<typeof loadProducts>>[number]>,
  locationId: string | undefined,
  /** Posmic CG-37 (D-490): the code searched for (normalised): a pack's barcode starts the line in that pack. */
  code?: string,
): Promise<PurchasableItemRow[]> {
  if (chosen.length === 0) return [];

  const [items, levels] = await Promise.all([
    readSellableItems(chosen, { locationId, tables: await loadTaxTables() }),
    locationId
      ? db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
          .from(stockLevels)
          .where(and(eq(stockLevels.locationId, idOf(locationId)), inArray(stockLevels.productId, [...new Set(chosen.map((row) => row.productId))])))
      : Promise.resolve([] as Array<{ productId: string; variantId: string | null; onHand: number }>),
  ]);
  const onHand = new Map(levels.map((level) => [`${level.productId}|${level.variantId ?? ""}`, level.onHand]));
  const packs = await buyPacksOf(chosen);
  const batched = new Map(matched.filter((product) => product.trackBatches === true).map((product) => [String(product._id), product.shelfLifeDays] as const));
  return items.map(
    (item): PurchasableItemRow => ({
      productId: item.productId,
      variantId: item.variantId,
      name: item.name,
      ...(item.sku ? { sku: item.sku } : {}),
      ...(item.barcode ? { barcode: item.barcode } : {}),
      unit: { name: item.unit.name, symbol: item.unit.symbol, decimals: item.unit.decimals },
      ...(item.unitCost !== undefined ? { unitCost: item.unitCost } : {}),
      taxGroup: item.taxGroup ? { id: item.taxGroup.id, name: item.taxGroup.name, rate: fractionToPercent(effectiveRate(item.taxGroup)) } : null,
      onHand: onHand.get(`${item.productId}|${item.variantId ?? ""}`) ?? 0,
      defaultSupplierId: item.defaultSupplierId,
      trackBatches: batched.has(item.productId),
      ...(batched.get(item.productId) ? { shelfLifeDays: batched.get(item.productId) } : {}),
      ...((): Pick<PurchasableItemRow, "packs" | "scannedPackId"> => {
        const own = packs.get(`${item.productId}|${item.variantId ?? ""}`);
        if (!own) return {};
        const scanned = code ? own.find((pack) => pack.barcode && normalizeLookupCode(pack.barcode) === code) : undefined;
        return { packs: own, ...(scanned ? { scannedPackId: scanned.id } : {}) };
      })(),
    }),
  );
}
