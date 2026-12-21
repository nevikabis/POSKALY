import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantManagerOf } from "@/lib/restaurant/kitchen-request";
import { issueKitchenScreenPairingCode } from "@/lib/restaurant/kitchen-screens";

type Params = { id: string };

/** POST /api/restaurant/kitchen/screens/:id/pairing-code — a new one-use code for a screen not paired now. */
export const POST = withApi<Params>(
  { auth: "user", permission: "restaurant.manage", rateLimit: { action: "restaurant:kitchen-screens", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session, params }) => successResponse(await issueKitchenScreenPairingCode(await restaurantManagerOf(request, session), params.id)),
);
