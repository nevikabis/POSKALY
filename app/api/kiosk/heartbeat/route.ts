import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api/response";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { kioskNewIntakeEnabled, recordKioskHeartbeat } from "@/lib/kiosk/kiosk-auth";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";

/** Valid paired devices keep their health/revoke signal even while new intake is switched off. */
export async function GET(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, settings] = await Promise.all([requireKiosk(request), getSettingsLean()]);
    await recordKioskHeartbeat(device);
    const kiosk = normalizePosSettings(settings.pos).kiosk;
    return successResponse({
      kind: device.kind,
      enabled: kioskNewIntakeEnabled(settings),
      defaultLocale: device.defaultLocale,
      branchName: device.branchName,
      idleSeconds: kiosk.idleSeconds,
      ticketFooter: kiosk.ticketFooter,
    });
  }, { rate: "browse" });
}
