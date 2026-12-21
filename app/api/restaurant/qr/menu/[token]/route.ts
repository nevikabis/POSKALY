import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { QrGuestParams } from "@/lib/restaurant/contracts";
import { guestQrPage } from "@/lib/restaurant/qr-page";
import { validateParams } from "@/lib/restaurant/restaurant-route";

/**
 * GET /api/restaurant/qr/menu/:token — rst-t6 (posmic qrMenuGet): the guest's page from the table's code, no sign-in.
 * A code that opens nothing answers `{ valid: false }`, all alike.
 */
export const GET = withApi<{ token: string }>({ auth: "optional", rateLimit: { action: "restaurant:qr:menu", preset: "browse" } }, async ({ params }) => {
  const { token } = validateParams(params, QrGuestParams);
  const page = await guestQrPage(token);
  return NextResponse.json({ success: true, data: page }, { headers: { "Cache-Control": "no-store" } });
});
