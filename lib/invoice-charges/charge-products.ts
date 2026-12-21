import "server-only";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import { CHARGE_CODES, CHARGE_LABELS, type ChargeCode } from "./charge-rules";

/**
 * BT port wave 2: posmic sells a typed invoice charge (transport, loading, cutting, other) as a custom line with no
 * product. Posify's sale lines always name a product, so each charge code is a system service product (SKU
 * `CHG-<CODE>`, price 0, made on first use, as wave 8's restaurant fees are). The line's price is the charge's amount;
 * the sale hook (`charge-sale-hooks.ts`) trusts it and records the charge.
 */
export const chargeSku = (code: ChargeCode) => `CHG-${code.toUpperCase()}`;

export async function chargeProductId(code: ChargeCode): Promise<string> {
  const sku = chargeSku(code);
  const db = getDb();
  const [found] = await db.select({ id: products._id }).from(products).where(eq(products.sku, sku)).limit(1);
  if (found) return found.id;
  await db.insert(products).values({ name: CHARGE_LABELS[code], sku, price: 0, kind: "service", status: "active" }).onConflictDoNothing();
  const [made] = await db.select({ id: products._id }).from(products).where(eq(products.sku, sku)).limit(1);
  if (!made) throw new Error(`Could not make the ${CHARGE_LABELS[code]} product`);
  return made.id;
}

/** The charge products that exist, by product id (a sale's lines are checked against them). */
export async function chargeProductCodes(): Promise<Map<string, ChargeCode>> {
  const rows = await getDb()
    .select({ id: products._id, sku: products.sku })
    .from(products)
    .where(inArray(products.sku, CHARGE_CODES.map(chargeSku)));
  return new Map(rows.map((row) => [row.id, CHARGE_CODES.find((code) => chargeSku(code) === row.sku)!]));
}
