import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { KitchenRefireBody } from "@/lib/restaurant/kitchen-contracts";
import { refireKitchenTicket } from "@/lib/restaurant/kitchen-refire";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

type Params = { id: string };

/**
 * POST /api/restaurant/kitchen/tickets/:id/refire { itemIds?, reason, note?, priority?, clientRequestId? } — the
 * ticket's items made again as a new ticket to its station (201); the same request key again answers that re-fire (200).
 */
export const POST = withApi<Params>(
  { auth: "optional" },
  async ({ request, session, params }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.refire);
    const body = await validateBody(request, KitchenRefireBody);
    const result = await refireKitchenTicket(caller, String(params.id).toLowerCase(), body);
    return successResponse(result, undefined, result.replayed ? 200 : 201);
  },
);
