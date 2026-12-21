import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { requireKioskSameOrigin } from "@/lib/kiosk/request";
import { KITCHEN_LIMITS, kitchenScreenOf } from "@/lib/restaurant/kitchen-request";
import { KITCHEN_SCREEN_COOKIE, unpairKitchenScreen } from "@/lib/restaurant/kitchen-screens";
import { assertRestaurantOn } from "@/lib/restaurant/restaurant-switch";

/** GET /api/restaurant/kitchen/screens/me — the paired screen this browser is (its name and branch); 401 when it is none. */
export const GET = withApi(
  {},
  async ({ request }) => {
    await assertRestaurantOn();
    return successResponse({ screen: await kitchenScreenOf(request, KITCHEN_LIMITS.read) });
  },
);

/**
 * DELETE /api/restaurant/kitchen/screens/me — the screen unpairs itself: its token is revoked and its cookie cleared. The
 * screen's page offers it ("Unpair this screen"); a manager's revoke does the same from the back office. Allowed on a demo
 * deployment as pairing is: a demo screen comes and goes.
 */
export const DELETE = withApi(
  { demo: "allow" },
  async ({ request }) => {
    requireKioskSameOrigin(request);
    // Not behind the restaurant switch: a screen can be unpaired while the restaurant is off (the switch off must never
    // leave a tablet that cannot be put away).
    const screen = await kitchenScreenOf(request, KITCHEN_LIMITS.move);
    await unpairKitchenScreen(screen);
    const response = successResponse({ unpaired: true });
    response.cookies.set(KITCHEN_SCREEN_COOKIE, "", { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 0 });
    return response;
  },
);
