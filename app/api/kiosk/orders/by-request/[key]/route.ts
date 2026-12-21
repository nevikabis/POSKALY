import { NextResponse } from "next/server";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { kioskOrderByRequest } from "@/lib/kiosk/orders";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** The result is scoped to the currently paired device, so an ID cannot reveal another kiosk's order. */
export async function GET(request: import("next/server").NextRequest, context: { params: Promise<{ key: string }> }): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, { key }] = await Promise.all([requireKiosk(request, { kind: "order" }), context.params]);
    if (!REQUEST_KEY.test(key)) throw new NotFoundError("Kiosk order");
    return successResponse({ order: await kioskOrderByRequest(device, key) });
  }, { rate: "browse" });
}
