import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { KitchenBranchQuery } from "@/lib/restaurant/kitchen-contracts";
import { listPrintQueue } from "@/lib/restaurant/kitchen-printing";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

/** GET /api/restaurant/kitchen/tickets/print-queue?locationId= — the branch's tickets still waiting for paper, oldest first. */
export const GET = withApi(
  { auth: "optional" },
  async ({ request, session }) => {
    const caller = await kitchenCallerOf(request, session, ["pos.access", "restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.read);
    const query = validateQuery(request, KitchenBranchQuery);
    const queue = await listPrintQueue(caller, { locationId: query.locationId });
    return successResponse({ tickets: queue.tickets, now: queue.now });
  },
);
