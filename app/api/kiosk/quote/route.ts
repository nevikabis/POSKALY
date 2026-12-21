import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { requireKioskNewIntake } from "@/lib/kiosk/kiosk-auth";
import { quoteKioskOrder } from "@/lib/kiosk/orders";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";
import { KioskQuoteSchema } from "@/lib/kiosk/schemas";

export async function POST(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, settings, input] = await Promise.all([
      requireKiosk(request, { kind: "order" }),
      getSettingsLean(),
      validateBody(request, KioskQuoteSchema),
    ]);
    requireKioskNewIntake(settings);
    return successResponse(await quoteKioskOrder(device, input));
  }, { mutation: true, rate: "moderate" });
}
