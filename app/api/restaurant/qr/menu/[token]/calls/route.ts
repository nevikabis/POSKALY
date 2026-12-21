import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { validateBody } from "@/lib/api/validate";
import { createSystemAuditContext } from "@/lib/audit";
import { QrGuestCallBody, QrGuestParams } from "@/lib/restaurant/contracts";
import { validateParams } from "@/lib/restaurant/restaurant-route";
import { raiseTableCall } from "@/lib/restaurant/table-calls";

/** POST /api/restaurant/qr/menu/:token/calls — rst-t6: a guest calls a waiter or asks for the bill (no sign-in, rate limited). */
export const POST = withApi<{ token: string }>({ auth: "optional", rateLimit: { action: "restaurant:qr:call", preset: "moderate" } }, async ({ request, params }) => {
  const { token } = validateParams(params, QrGuestParams);
  const body = await validateBody(request, QrGuestCallBody);
  const { call, created } = await raiseTableCall(token, body, { ip: getClientIP(request), audit: createSystemAuditContext() });
  return NextResponse.json({ success: true, data: { call, replayed: !created } }, { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
});
