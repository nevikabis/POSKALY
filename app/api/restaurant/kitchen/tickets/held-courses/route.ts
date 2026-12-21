import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { KitchenBranchQuery } from "@/lib/restaurant/kitchen-contracts";
import { heldCoursesAt } from "@/lib/restaurant/kitchen-courses";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

/** GET /api/restaurant/kitchen/tickets/held-courses?locationId=&stationId= — the courses the branch's tabs hold back, greyed on the board. */
export const GET = withApi(
  { auth: "optional" },
  async ({ request, session }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.held);
    const query = validateQuery(request, KitchenBranchQuery);
    return successResponse({ courses: await heldCoursesAt(caller, { locationId: query.locationId, stationId: query.stationId ?? null }) });
  },
);
