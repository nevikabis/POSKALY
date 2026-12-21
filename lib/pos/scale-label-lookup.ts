import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";
import { scaleCodeSpellings } from "@/lib/barcode/scale-barcode";
import { db } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import { toPOSProducts } from "@/lib/pos/list-products";
import type { POSProduct } from "@/lib/pos/pos-types";
import { loadProducts } from "@/lib/products/product-record";

/**
 * CRM 2 P44 (X1-F): the active products whose scale code is `itemCode`
 * (leading zeros or not: lib/barcode/scale-barcode.ts `scaleCodeKey`), as the
 * till sells them at this branch. `found` counts them before the branch's own
 * list, as `tillBarcodeProducts` does, so a label for an item not sold here
 * can say so. The scale code's unique index answers it.
 */
export async function tillScaleLabelProducts(itemCode: string, locationId: string): Promise<{ found: number; products: POSProduct[] }> {
  const rows = await db
    .select({ _id: products._id })
    .from(products)
    .where(and(inArray(products.scaleCode, scaleCodeSpellings(itemCode)), eq(products.status, "active")))
    .orderBy(asc(products._id));
  if (rows.length === 0) return { found: 0, products: [] };
  const found = await loadProducts(rows.map((row) => row._id));
  return { found: found.length, products: await toPOSProducts(found, { locationId }) };
}
