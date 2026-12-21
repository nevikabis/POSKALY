import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createSystemAuditContext } from "@/lib/audit";
import { QrGuestOrderBody, QrGuestOrdersQuery, QrGuestParams } from "@/lib/restaurant/contracts";
import { guestQrOrders, placeQrOrder } from "@/lib/restaurant/qr-orders";
import { validateParams } from "@/lib/restaurant/restaurant-route";

const NO_STORE = { "Cache-Control": "no-store" };

/** POST /api/restaurant/qr/menu/:token/orders — rst-t6: a guest's order from the table's code (no sign-in, rate limited). */
export const POST = withApi<{ token: string }>({ auth: "optional", rateLimit: { action: "restaurant:qr:order", preset: "moderate" } }, async ({ request, params }) => {
  const { token } = validateParams(params, QrGuestParams);
  const body = await validateBody(request, QrGuestOrderBody);
  const { order, replayed } = await placeQrOrder(token, body, { ip: getClientIP(request), audit: createSystemAuditContext() });
  return NextResponse.json({ success: true, data: { ...order, replayed } }, { status: replayed ? 200 : 201, headers: NO_STORE });
});

/** GET /api/restaurant/qr/menu/:token/orders?ids= — rst-t6: the guest's own orders at this table, by the ids their page placed. */
export const GET = withApi<{ token: string }>({ auth: "optional", rateLimit: { action: "restaurant:qr:menu", preset: "browse" } }, async ({ request, params }) => {
  const { token } = validateParams(params, QrGuestParams);
  const query = validateQuery(request, QrGuestOrdersQuery);
  return NextResponse.json({ success: true, data: await guestQrOrders(token, query.ids.split(",")) }, { headers: NO_STORE });
});
