import { NextResponse } from "next/server";
import { computeEtag, matchesIfNoneMatch, notModifiedResponse } from "@/lib/api/etag";
import { successResponse } from "@/lib/api/response";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { kioskCatalogFor } from "@/lib/kiosk/catalog";
import { requireKioskNewIntake } from "@/lib/kiosk/kiosk-auth";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";

export async function GET(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const [device, settings] = await Promise.all([requireKiosk(request, { kind: "order" }), getSettingsLean()]);
    requireKioskNewIntake(settings);
    const catalog = await kioskCatalogFor(device);
    const etag = computeEtag({ kiosk: device.id, catalog: catalog.dto });
    if (matchesIfNoneMatch(request, etag)) return notModifiedResponse(etag);
    const response = successResponse(catalog.dto);
    response.headers.set("ETag", etag);
    response.headers.set("Cache-Control", "private, no-cache, must-revalidate");
    return response;
  }, { rate: "browse" });
}
