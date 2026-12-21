import { NextResponse } from "next/server";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { isValidId } from "@/lib/ids";
import { kioskOrderById } from "@/lib/kiosk/orders";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";

export async function GET(request: import("next/server").NextRequest, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, { id }] = await Promise.all([requireKiosk(request, { kind: "order" }), context.params]);
    if (!isValidId(id)) throw new NotFoundError("Kiosk order");
    return successResponse({ order: await kioskOrderById(device, id) });
  }, { rate: "browse" });
}
