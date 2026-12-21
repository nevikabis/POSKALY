import { NextResponse } from "next/server";
import { AuthenticationError } from "@/lib/api/errors";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { checkRateLimit } from "@/lib/rate-limit";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { KIOSK_DEVICE_COOKIE, requireKioskNewIntake } from "@/lib/kiosk/kiosk-auth";
import { consumeKioskPairingCode } from "@/lib/kiosk/pairing";
import { KioskPairSchema } from "@/lib/kiosk/schemas";
import { invalidKioskPairing, kioskRoute } from "@/lib/kiosk/request";

/** The one public bootstrap exception: a short-lived code becomes an httpOnly device cookie. */
export async function POST(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const settings = await getSettingsLean();
    requireKioskNewIntake(settings);
    const limit = await checkRateLimit(`kiosk-pair:${getClientIP(request)}`, { windowMs: 10 * 60_000, max: 5 });
    if (!limit.allowed) {
      const error = new AuthenticationError("Too many pairing attempts. Please wait and try again.");
      error.code = "KIOSK_PAIRING_RATE_LIMIT";
      throw error;
    }
    const input = await validateBody(request, KioskPairSchema);
    const paired = await consumeKioskPairingCode({ code: input.code });
    if (!paired) invalidKioskPairing();
    const response = successResponse({ kind: paired.device.kind, defaultLocale: paired.device.defaultLocale });
    response.cookies.set(KIOSK_DEVICE_COOKIE, paired.token, {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: 365 * 24 * 60 * 60,
    });
    return response;
  }, { mutation: true, rate: "strict" });
}
