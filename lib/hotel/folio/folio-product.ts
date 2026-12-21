import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import type { CreateSaleLineInput } from "@/lib/sales/create-sale";

/**
 * BT port wave 9: posmic's folio bill sells the folio's lines as custom lines (`jobLabour`). Posify's sale has no custom
 * lines: each folio line is a line of one system service product (no stock), "Hotel folio charge" (SKU `HTL-FOLIO`), with
 * the line's label as its note and the folio's price trusted by index (as a quotation's). Made the first time it is needed.
 */

const FOLIO_SKU = "HTL-FOLIO";

export async function folioProductId(): Promise<string> {
  const db = getDb();
  const [found] = await db.select({ id: products._id }).from(products).where(eq(products.sku, FOLIO_SKU)).limit(1);
  if (found) return found.id;
  await db.insert(products).values({ name: "Hotel folio charge", sku: FOLIO_SKU, price: 0, kind: "service", status: "active" }).onConflictDoNothing();
  const [made] = await db.select({ id: products._id }).from(products).where(eq(products.sku, FOLIO_SKU)).limit(1);
  if (!made) throw new Error("Could not make the Hotel folio charge product");
  return made.id;
}

/** The folio's lines as sale lines, and their prices to trust. */
export async function folioSaleLines(lines: ReadonlyArray<{ label: string; qty: number; price: number; customTaxGroup?: string | null }>): Promise<{ lines: CreateSaleLineInput[]; trustedPrices: Map<number, number> }> {
  const productId = await folioProductId();
  const trustedPrices = new Map<number, number>();
  const out = lines.map((line, index) => {
    trustedPrices.set(index, line.price);
    return { productId, qty: line.qty, price: line.price, note: line.label.slice(0, 200), customTaxGroup: line.customTaxGroup } satisfies CreateSaleLineInput;
  });
  return { lines: out, trustedPrices };
}
