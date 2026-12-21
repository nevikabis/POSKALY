import "server-only";

import { and, asc, eq, exists, inArray, or, type SQL } from "drizzle-orm";
import { cleanScannedCode, normalizeLookupCode } from "@/lib/catalog/barcodes";
import { db } from "@/lib/pg/client";
import { products, productUnits, productVariants } from "@/lib/pg/schema";
import type { ProductStatus } from "@/lib/products/product-kinds";
import { loadProducts, type ProductRecord } from "@/lib/products/product-record";

/**
 * The products a scanned code could be — the till's scan, the label dialog
 * and the product list's code search all ask this, so a code one finds the
 * others find too. Which of them it is, product or variant, barcode or SKU, is
 * `resolvePOSBarcodeMatch`'s to say (./barcode-lookup.ts).
 *
 * Two steps: the normalised fields are indexed and the raw ones are not. A
 * single `or` holding the raw branches would scan the table on EVERY scan;
 * normalised first keeps the hot path indexed, and the raw fallback (for
 * products imported before their normalised fields existed) runs only when
 * that found nothing.
 *
 * Each candidate comes back whole (lib/products/product-record.ts). `T`
 * names the shape a caller reads it as.
 */
export async function findBarcodeCandidates<T = ProductRecord>(
  rawCode: string,
  options: {
    /** The statuses the caller may see, in both steps. */
    statuses: readonly ProductStatus[];
    limit?: number;
  },
): Promise<T[]> {
  const code = cleanScannedCode(rawCode);
  const normalizedCode = normalizeLookupCode(code);
  if (!normalizedCode) return [];
  const limit = options.limit ?? 25;

  const candidateIds = async (product: SQL, variant: SQL) => {
    const rows = await db
      .select({ _id: products._id })
      .from(products)
      .where(
        and(
          inArray(products.status, [...options.statuses]),
          or(product, exists(db.select({ one: productVariants._id }).from(productVariants).where(and(eq(productVariants.productId, products._id), variant)))),
        ),
      )
      .orderBy(asc(products._id))
      .limit(limit);
    return rows.map((row) => row._id);
  };

  let ids = await candidateIds(
    or(
      eq(products.barcodeNormalized, normalizedCode),
      eq(products.skuNormalized, normalizedCode),
      // Posmic CG-37 (D-490): a pack's barcode names its product (the matcher says which pack).
      exists(db.select({ one: productUnits._id }).from(productUnits).where(and(eq(productUnits.productId, products._id), eq(productUnits.barcodeNormalized, normalizedCode)))),
    )!,
    or(eq(productVariants.barcodeNormalized, normalizedCode), eq(productVariants.skuNormalized, normalizedCode))!,
  );
  if (ids.length === 0) {
    const rawCandidates = [...new Set([code, code.toUpperCase(), rawCode].filter(Boolean))];
    ids = await candidateIds(
      or(inArray(products.barcode, rawCandidates), inArray(products.sku, rawCandidates))!,
      or(inArray(productVariants.barcode, rawCandidates), inArray(productVariants.sku, rawCandidates))!,
    );
  }
  const found = await loadProducts(ids);
  const order = new Map(ids.map((id, index) => [id, index]));
  return found.sort((a, b) => (order.get(a._id) ?? 0) - (order.get(b._id) ?? 0)) as unknown as T[];
}
