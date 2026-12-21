import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { readKitchenTicket } from "@/lib/restaurant/kitchen";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

type Params = { id: string };

/** GET /api/restaurant/kitchen/tickets/:id — one ticket with its items; 404 outside the caller's branches. */
export const GET = withApi<Params>(
  { auth: "optional" },
  async ({ request, session, params }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.read);
    return successResponse(await readKitchenTicket(caller, String(params.id).toLowerCase()));
  },
);
