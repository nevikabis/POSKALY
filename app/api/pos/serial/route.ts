import { NextResponse } from "next/server";
import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { shelfUnitByCode } from "@/lib/inventory/serial-lists";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { toPOSProducts } from "@/lib/pos/list-products";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";
import { loadProducts } from "@/lib/products/product-record";

/**
 * GET /api/pos/serial?registerId=&code= — CRM 2 P36 (X2-B): a scanned code
 * no item has may be a unit's serial (IMEI). When a unit with it is on the
 * branch's shelf, the answer is its item as the till sells it here and the
 * unit's serial; the till adds the line with it. `NO_MATCH` 404 otherwise.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:serial", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const { searchParams } = new URL(request.url);
    const registerId = searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    const { locationId } = await loadTillRegister(registerId, actor.operator);
    const code = (searchParams.get("code") || "").trim();
    if (!code) throw new ValidationError("Scan code is required");

    // Kiosk mode: the units are on the shelves the branch sells from.
    const unit = await shelfUnitByCode(code, await stockLocationOf(locationId));
    const [product] = unit ? await toPOSProducts(await loadProducts([unit.productId]), { locationId }) : [];
    if (!unit || !product) {
      return NextResponse.json({ success: false, code: "NO_MATCH", message: "No unit in stock here has this serial number." }, { status: 404 });
    }
    const variant = unit.variantId ? product.variants.find((entry) => entry._id === unit.variantId) : undefined;
    return NextResponse.json({ success: true, data: { product, ...(variant ? { variant } : {}), serial: unit.serial } });
  },
);
