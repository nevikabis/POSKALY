import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { placeKioskOrder } from "@/lib/kiosk/orders";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";
import { KioskOrderSchema } from "@/lib/kiosk/schemas";

/** A same-key replay is intentionally accepted after intake is switched off. */
export async function POST(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, input] = await Promise.all([
      requireKiosk(request, { kind: "order" }),
      validateBody(request, KioskOrderSchema),
    ]);
    const result = await placeKioskOrder(device, input);
    return successResponse(result, undefined, result.replay ? 200 : 201);
  }, { mutation: true, rate: "moderate" });
}
