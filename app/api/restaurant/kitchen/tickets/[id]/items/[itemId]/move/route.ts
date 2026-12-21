import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { moveKitchenTicketItem } from "@/lib/restaurant/kitchen";
import { KitchenItemMoveBody } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

type Params = { id: string; itemId: string };

/** POST /api/restaurant/kitchen/tickets/:id/items/:itemId/move { status } — one item ready, or back to new; the ticket follows. */
export const POST = withApi<Params>(
  { auth: "optional" },
  async ({ request, session, params }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen"], KITCHEN_LIMITS.move);
    const body = await validateBody(request, KitchenItemMoveBody);
    return successResponse(await moveKitchenTicketItem(caller, String(params.id).toLowerCase(), String(params.itemId).toLowerCase(), body));
  },
);
