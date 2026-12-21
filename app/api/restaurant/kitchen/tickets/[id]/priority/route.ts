import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { KitchenPriorityBody } from "@/lib/restaurant/kitchen-contracts";
import { setKitchenTicketPriority } from "@/lib/restaurant/kitchen-refire";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

type Params = { id: string };

/** POST /api/restaurant/kitchen/tickets/:id/priority { priority } — rush a ticket on the board, or put it back in its turn. */
export const POST = withApi<Params>(
  { auth: "optional" },
  async ({ request, session, params }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.move);
    const body = await validateBody(request, KitchenPriorityBody);
    return successResponse(await setKitchenTicketPriority(caller, String(params.id).toLowerCase(), body));
  },
);
