import { NextResponse } from "next/server";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { and, eq } from "drizzle-orm";
import { withApi } from "@/lib/api/handler";
import { cleanScannedCode, normalizeLookupCode } from "@/lib/catalog/barcodes";
import type { POSProduct } from "@/lib/pos/pos-types";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";
import { tillBarcodeProducts, tillPosSettings } from "@/lib/pos/route-data";
import { resolvePOSBarcodeMatch, type POSBarcodeMatch } from "@/lib/products/barcode-lookup";
import { productAllowsOversell } from "@/lib/products/stock-policy";
import { withTillOversellPolicy } from "@/lib/settings/sections/pos";
import { comboCanMake } from "@/lib/pos/combo-cart";
import { parseScaleBarcode } from "@/lib/barcode/scale-barcode";
import { findScaleLabelProduct } from "@/lib/pos/offline-catalog";
import { tillScaleLabelProducts } from "@/lib/pos/scale-label-lookup";
import { getDb } from "@/lib/pg/client";
import { kioskOrders } from "@/lib/pg/schema";
import { isKioskOrderNumber } from "@/lib/kiosk/order-number";

function barcodeError(code: string, message: string, status: number, data?: Record<string, unknown>) {
  return NextResponse.json({ success: false, code, message, ...(data ? { data } : {}) }, { status });
}

function serializeMatch(match: POSBarcodeMatch<POSProduct>) {
  // Posmic CG-37 (D-490): a pack's own barcode names the pack the line is sold in.
  return { field: match.field, scope: match.scope, product: match.product, variant: match.variant, ...(match.pack ? { pack: match.pack } : {}) };
}

/** Whether the branch has none of `product` to sell, as the till's rules read it. */
function soldOut(product: POSProduct, stock: number, pos: Awaited<ReturnType<typeof tillPosSettings>>): boolean {
  // A combo: none can be made from its parts' shelves here (docs/COMBO_PLAN.md §4.5).
  return product.combo ? comboCanMake(product.combo, pos) === 0 : !productAllowsOversell(withTillOversellPolicy(pos, product)) && stock <= 0;
}

/**
 * CRM 2 P44 (X1-F): a code no item has, read as a scale's label
 * (lib/barcode/scale-barcode.ts): null when it is none (or the setting is
 * off), so the lookup answers as it always has. A label answers with its
 * item and the weight or price printed on it; the till works out the line's
 * quantity at the price it charges (`scaleLineQuantity`). A wrong check digit
 * is `SCALE_CHECK_DIGIT` 422, a code no product has `SCALE_NO_ITEM` 404.
 */
async function scaleLabelAnswer(code: string, normalizedCode: string, locationId: string): Promise<NextResponse | null> {
  const pos = await tillPosSettings();
  const reading = parseScaleBarcode(code, pos.scaleBarcodes);
  if (reading.status === "not_scale") return null;
  if (reading.status === "bad_check_digit") {
    return barcodeError("SCALE_CHECK_DIGIT", "This scale label did not scan right (its check digit is wrong). Scan it again.", 422, { code, normalizedCode });
  }
  const { found, products } = await tillScaleLabelProducts(reading.itemCode, locationId);
  if (found > 0 && products.length === 0) {
    return barcodeError("NOT_SOLD_HERE", "This item is not sold at this branch.", 409, { code, normalizedCode });
  }
  const label = findScaleLabelProduct(products, code, pos.scaleBarcodes);
  if (label.status !== "matched") {
    return barcodeError("SCALE_NO_ITEM", "No product has this scale code.", 404, { code, normalizedCode, itemCode: reading.itemCode });
  }
  const match = { field: "scale" as const, scope: "product" as const, product: label.product, variant: undefined };
  if (soldOut(label.product, label.product.stock, pos)) {
    return barcodeError("OUT_OF_STOCK", "The scanned item is out of stock at this branch.", 409, { code, normalizedCode, match });
  }
  return NextResponse.json({
    success: true,
    data: { status: "matched", code, normalizedCode, match, scale: { itemCode: label.itemCode, mode: label.mode, value: label.value } },
  });
}

/**
 * GET /api/pos/barcode?registerId=&code= — exact normalised lookup for a
 * scanned code (main-app's route on M1's candidates and matcher), with the
 * branch's stock on the answer. `NO_MATCH` 404, `MULTIPLE_MATCHES` 409,
 * `VARIANT_REQUIRED` 409, `OUT_OF_STOCK` 409, `NOT_SOLD_HERE` 409 (the item is
 * not on this branch's list) — the terminal reads the code. With Settings →
 * POS → scale barcodes on, a code no item has may be a scale's label
 * (`scaleLabelAnswer`): `SCALE_CHECK_DIGIT` 422, `SCALE_NO_ITEM` 404.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:barcode", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const { searchParams } = new URL(request.url);
    const registerId = searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    const { locationId } = await loadTillRegister(registerId, actor.operator);
    const rawCode = searchParams.get("code") || "";
    const code = cleanScannedCode(rawCode);
    const normalizedCode = normalizeLookupCode(code);
    if (!normalizedCode) throw new ValidationError("Scan code is required");

    // A KIO receipt is an instruction to open the staff queue, never a SKU.
    // Return only its non-identifying ticket data, scoped to this till's branch.
    if (isKioskOrderNumber(code)) {
      if (!hasPermission(actor.operator.permissions, "pos.kiosk_orders")) throw new AuthorizationError("You cannot manage kiosk orders at this register");
      const [order] = await getDb()
        .select({ number: kioskOrders.number, ticket: kioskOrders.ticket })
        .from(kioskOrders)
        .where(and(eq(kioskOrders.locationId, locationId), eq(kioskOrders.number, code.toUpperCase())))
        .limit(1);
      if (!order) return barcodeError("KIOSK_ORDER_NOT_FOUND", "No kiosk order was found for this ticket.", 404, { code, normalizedCode });
      return NextResponse.json({ success: true, data: { status: "kiosk_order", code, normalizedCode, kioskOrder: order } });
    }

    const { found, products } = await tillBarcodeProducts(rawCode, locationId);
    // CRM 2 P44: no item has this code; it may be a scale's label (never while the setting is off).
    if (found === 0) {
      const label = await scaleLabelAnswer(code, normalizedCode, locationId);
      if (label) return label;
    }
    if (found > 0 && products.length === 0) {
      return barcodeError("NOT_SOLD_HERE", "This item is not sold at this branch.", 409, { code, normalizedCode });
    }
    const result = resolvePOSBarcodeMatch(products, code);
    if (result.status === "none") return barcodeError("NO_MATCH", "No product found for the scanned code.", 404, { code, normalizedCode });
    if (result.status === "multiple") {
      return barcodeError("MULTIPLE_MATCHES", "Multiple products match this code. Fix the duplicate SKU or barcode values.", 409, {
        code,
        normalizedCode,
        matches: result.matches.map(serializeMatch),
      });
    }
    const { match } = result;
    if (!match.variant && match.product.variants.length > 0) {
      return barcodeError("VARIANT_REQUIRED", "This product has variants. Scan a variant barcode or SKU.", 409, { code, normalizedCode, match: serializeMatch(match) });
    }
    const stock = match.variant?.stock ?? match.product.stock;
    const pos = await tillPosSettings();
    if (soldOut(match.product, stock, pos)) {
      return barcodeError("OUT_OF_STOCK", "The scanned item is out of stock at this branch.", 409, { code, normalizedCode, match: serializeMatch(match) });
    }
    return NextResponse.json({ success: true, data: { status: "matched", code, normalizedCode, match: serializeMatch(match) } });
  },
);
