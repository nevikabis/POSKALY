import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantDeliveriesHandInContract as HAND_IN, restaurantDeliveriesToHandInContract as TO_HAND_IN } from "@/lib/restaurant/contracts";
import { handInDeliveries, listToHandIn } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf, tabActorOf } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/deliveries/hand-in?locationId=&riderId= — rst-t4: deliveries delivered unpaid, not handed in yet. */
export const GET = withApi(gateOf(TO_HAND_IN), async ({ request, session }) => {
  const query = validateQuery(request, TO_HAND_IN.query);
  const deliveries = await listToHandIn(await floorWorkerOf(request, session), query.locationId, query.riderId ?? null);
  return successResponse({ deliveries: deliveries.map(deliveryWire) });
});

/**
 * POST /api/restaurant/deliveries/hand-in — rst-t4: a rider hands in what they collected at this drawer: each delivery's
 * tab paid with the tender it was collected by, once (`dlv-<id>`; a second hand-in is refused).
 */
export const POST = withApi(gateOf(HAND_IN), async ({ request, session }) => {
  const body = await validateBody(request, HAND_IN.body);
  return successResponse({ results: await handInDeliveries(await tabActorOf(request, session), body) });
});
