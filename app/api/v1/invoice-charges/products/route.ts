import { inArray } from "drizzle-orm";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertFeature } from "@/lib/business-type";
import { chargeProductId } from "@/lib/invoice-charges/charge-products";
import { CHARGE_CODES, type ChargeCode } from "@/lib/invoice-charges/charge-rules";
import { getDb } from "@/lib/pg/client";
import { products as productsTable } from "@/lib/pg/schema";
import { resolveProductTaxGroups } from "@/lib/tax/tax-data";

/**
 * GET /api/v1/invoice-charges/products — BT port wave 2: the system product each charge code sells as (made on first
 * use), for the till's Charges button: its line names that product and carries `charge: { code }`.
 *
 * Posmic POS-107 (16ed5588c): `taxGroups`, the group the sale charges each of them at the till's branch (`?locationId=`:
 * the product's own, the branch's default, the business's), so the cart taxes the line as the sale is booked; null:
 * tax-free. Without it the cart showed a charge untaxed that the sale then taxed at the default group.
 */
const LOCATION_ID = /^[a-f0-9]{24}$/i;

export const GET = withApi({ auth: "user", permission: "pos.access", rateLimit: { action: "invoice-charges:products", preset: "lenient" } }, async ({ request }) => {
  await assertFeature("charges");
  const products: Partial<Record<ChargeCode, string>> = {};
  for (const code of CHARGE_CODES) products[code] = await chargeProductId(code);
  const locationId = new URL(request.url).searchParams.get("locationId");
  const rows = await getDb()
    .select({ _id: productsTable._id, kind: productsTable.kind, chargeTax: productsTable.chargeTax, taxGroupId: productsTable.taxGroupId, categoryId: productsTable.categoryId })
    .from(productsTable)
    .where(inArray(productsTable._id, Object.values(products) as string[]));
  const groups = await resolveProductTaxGroups(rows, { locationId: locationId && LOCATION_ID.test(locationId) ? locationId : null });
  const taxGroups: Partial<Record<ChargeCode, string | null>> = {};
  for (const code of CHARGE_CODES) taxGroups[code] = groups.get(String(products[code]))?.id ?? null;
  return successResponse({ products, taxGroups });
});
