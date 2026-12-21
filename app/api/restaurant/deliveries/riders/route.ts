import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantDeliveriesRidersContract as RIDERS } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";
import { listRiders } from "@/lib/restaurant/riders";

/** GET /api/restaurant/deliveries/riders?locationId= — rst-t4: the branch's riders (`restaurant.deliver`). */
export const GET = withApi(gateOf(RIDERS), async ({ request, session }) => {
  const query = validateQuery(request, RIDERS.query);
  return successResponse({ riders: await listRiders(await floorWorkerOf(request, session), query.locationId) });
});
