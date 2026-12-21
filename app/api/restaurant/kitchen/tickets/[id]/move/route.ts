import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { moveKitchenTicket } from "@/lib/restaurant/kitchen";
import { KitchenMoveBody } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

type Params = { id: string };

/**
 * POST /api/restaurant/kitchen/tickets/:id/move { status } — the board moves a ticket (start, ready, served, one step
 * back, a recall). A move another screen made first is a 409 with the status found.
 */
export const POST = withApi<Params>(
  { auth: "optional" },
  async ({ request, session, params }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.move);
    const body = await validateBody(request, KitchenMoveBody);
    return successResponse(await moveKitchenTicket(caller, String(params.id).toLowerCase(), body));
  },
);
