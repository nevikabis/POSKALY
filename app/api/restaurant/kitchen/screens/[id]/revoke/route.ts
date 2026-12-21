import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantManagerOf } from "@/lib/restaurant/kitchen-request";
import { revokeKitchenScreen } from "@/lib/restaurant/kitchen-screens";

type Params = { id: string };

/** POST /api/restaurant/kitchen/screens/:id/revoke — the screen's token and any pairing code stop working at once. */
export const POST = withApi<Params>(
  { auth: "user", permission: "restaurant.manage", rateLimit: { action: "restaurant:kitchen-screens", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session, params }) => successResponse({ screen: await revokeKitchenScreen(await restaurantManagerOf(request, session), params.id) }),
);
