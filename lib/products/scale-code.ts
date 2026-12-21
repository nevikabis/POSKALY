import "server-only";

import { and, eq, inArray, ne } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { scaleCodeSpellings } from "@/lib/barcode/scale-barcode";
import { products, units } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/** CRM 2 P43: a scale code is the item's number on a scale's label, 1 to 6 digits. */
export const SCALE_CODE_PATTERN = /^\d{1,6}$/;

/**
 * CRM 2 P43 (X1-F): the rules a product's `scaleCode` keeps, checked on every
 * save that leaves it set. The scale weighs it, so its unit has decimals (a
 * kilo, not a piece); a label names one item, so not a combo, a gift card or
 * a product with variants; and no other product has the same number, leading
 * zeros or not ("01234" is "1234"), which the column's unique index alone
 * would not see.
 */
export async function assertScaleCodeFits(tx: Tx, productId: string | null, doc: Record<string, unknown>): Promise<void> {
  const code = typeof doc.scaleCode === "string" ? doc.scaleCode : null;
  if (code === null) return;
  const refuse = (message: string) => new ValidationError({ scaleCode: [message] });
  if (!SCALE_CODE_PATTERN.test(code)) throw refuse("A scale code is 1 to 6 digits");
  if (doc.kind === "combo" || doc.kind === "gift_card") throw refuse("A combo or a gift card is not weighed: it takes no scale code");
  if (Array.isArray(doc.variants) && doc.variants.length > 0) throw refuse("A product with variants takes no scale code: a label names one item");
  const unitId = typeof doc.unitId === "string" && doc.unitId ? doc.unitId : null;
  const [unit] = unitId ? await tx.select({ decimals: units.decimals }).from(units).where(eq(units._id, unitId)).limit(1) : [];
  if (!unit || unit.decimals <= 0) throw refuse("A scale code needs a unit with decimals (a kilo, not a piece)");
  const taken = await tx
    .select({ name: products.name })
    .from(products)
    .where(and(inArray(products.scaleCode, scaleCodeSpellings(code)), ...(productId ? [ne(products._id, productId)] : [])))
    .limit(1);
  if (taken[0]) throw refuse(`Scale code ${code} is already used by ${taken[0].name}`);
}
