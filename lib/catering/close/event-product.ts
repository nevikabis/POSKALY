import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import type { CreateSaleLineInput } from "@/lib/sales/create-sale";

/**
 * Catering port (posmic D-806): posmic's final bill sells an event's package, extras and charges as custom lines
 * (`cateringEvent`). Posify's sale has no custom lines: each bill line is a line of one system service product (no stock),
 * "Catering event charge" (SKU `CTR-EVENT`), with the line's label as its note and the event's price trusted by index, as
 * the hotel folio's bill does (lib/hotel/folio/folio-product.ts). Made the first time it is needed.
 */

const EVENT_SKU = "CTR-EVENT";

export async function eventProductId(): Promise<string> {
  const db = getDb();
  const [found] = await db.select({ id: products._id }).from(products).where(eq(products.sku, EVENT_SKU)).limit(1);
  if (found) return found.id;
  await db.insert(products).values({ name: "Catering event charge", sku: EVENT_SKU, price: 0, kind: "service", status: "active", notForSale: true }).onConflictDoNothing();
  const [made] = await db.select({ id: products._id }).from(products).where(eq(products.sku, EVENT_SKU)).limit(1);
  if (!made) throw new Error("Could not make the Catering event charge product");
  return made.id;
}

/** The event's bill lines as sale lines, and their prices to trust. */
export async function eventSaleLines(lines: ReadonlyArray<{ label: string; qty: number; price: number }>): Promise<{ lines: CreateSaleLineInput[]; trustedPrices: Map<number, number> }> {
  const productId = await eventProductId();
  const trustedPrices = new Map<number, number>();
  const out = lines.map((line, index) => {
    trustedPrices.set(index, line.price);
    return { productId, qty: line.qty, price: line.price, note: line.label.slice(0, 200) } satisfies CreateSaleLineInput;
  });
  return { lines: out, trustedPrices };
}
