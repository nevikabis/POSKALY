import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantDeliveriesMineContract as MINE } from "@/lib/restaurant/contracts";
import { amountsToCollect, listMyDeliveries } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/deliveries/mine — rst-t4: a rider's own deliveries, what each collects, and what they hold. */
export const GET = withApi(gateOf(MINE), async ({ request, session }) => {
  const actor = await floorWorkerOf(request, session);
  const { deliveries, holding } = await listMyDeliveries(actor);
  const collect = await amountsToCollect(actor, deliveries);
  return successResponse({
    deliveries: deliveries.map((delivery) => ({ ...deliveryWire(delivery), collect: collect.get(delivery.id) ?? null })),
    holding,
  });
});
