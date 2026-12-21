import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { KitchenScreenCreateBody, KitchenScreensQuery } from "@/lib/restaurant/kitchen-contracts";
import { restaurantManagerOf } from "@/lib/restaurant/kitchen-request";
import { createKitchenScreen, listKitchenScreens } from "@/lib/restaurant/kitchen-screens";

/** GET /api/restaurant/kitchen/screens?locationId= — a branch's kitchen screens and whether each is paired. */
export const GET = withApi(
  { auth: "user", permission: "restaurant.manage", rateLimit: { action: "restaurant:kitchen-screens:read", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, KitchenScreensQuery);
    const actor = await restaurantManagerOf(request, session);
    return successResponse({ screens: await listKitchenScreens(actor.scope, query.locationId) });
  },
);

/** POST /api/restaurant/kitchen/screens { locationId, name } — names a screen and answers its one-use pairing code (shown once). */
export const POST = withApi(
  { auth: "user", permission: "restaurant.manage", rateLimit: { action: "restaurant:kitchen-screens", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session }) => {
    const body = await validateBody(request, KitchenScreenCreateBody);
    return successResponse(await createKitchenScreen(await restaurantManagerOf(request, session), body), undefined, 201);
  },
);
