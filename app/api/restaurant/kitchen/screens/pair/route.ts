import { AuthenticationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { getClientIP } from "@/lib/api/rate-limit-middleware";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { requireKioskSameOrigin } from "@/lib/kiosk/request";
import { checkRateLimit } from "@/lib/rate-limit";
import { KitchenScreenPairBody } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_SCREEN_COOKIE, pairKitchenScreen } from "@/lib/restaurant/kitchen-screens";
import { assertRestaurantOn } from "@/lib/restaurant/restaurant-switch";

function invalidPairing(): never {
  const error = new AuthenticationError("This pairing code is invalid, expired, or no longer available");
  error.code = "KITCHEN_SCREEN_PAIRING_INVALID";
  throw error;
}

/**
 * POST /api/restaurant/kitchen/screens/pair { code } — the kitchen screen's own page trades a manager's one-use code for
 * its device token, set as an httpOnly cookie that never reaches the page's script. No one is signed in; the request
 * must come from this app's own page, and an address gets five tries in ten minutes. A wrong, lapsed or used code is
 * answered alike.
 */
export const POST = withApi(
  { rateLimit: { action: "restaurant:kitchen-screens:pair", preset: "strict" } },
  async ({ request }) => {
    requireKioskSameOrigin(request);
    await assertRestaurantOn();
    const limit = await checkRateLimit(`kitchen-screen-pair:${getClientIP(request)}`, { windowMs: 10 * 60_000, max: 5 });
    if (!limit.allowed) {
      const error = new AuthenticationError("Too many pairing attempts. Please wait and try again.");
      error.code = "KITCHEN_SCREEN_PAIRING_RATE_LIMIT";
      throw error;
    }
    const input = await validateBody(request, KitchenScreenPairBody);
    const paired = await pairKitchenScreen({ code: input.code });
    if (!paired) invalidPairing();
    const response = successResponse({ screen: paired.screen });
    response.cookies.set(KITCHEN_SCREEN_COOKIE, paired.token, { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 365 * 24 * 60 * 60 });
    return response;
  },
);
