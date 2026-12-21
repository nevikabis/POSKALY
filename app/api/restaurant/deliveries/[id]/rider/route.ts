import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantDeliveriesRiderContract as RIDER } from "@/lib/restaurant/contracts";
import { assignRider } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/deliveries/:id/rider — rst-t4: gives the order its rider (or none while it is not out). */
export const POST = withApi<{ id: string }>(gateOf(RIDER), async ({ request, params, session }) => {
  const { id } = validateParams(params, RIDER.params);
  const body = await validateBody(request, RIDER.body);
  return successResponse({ delivery: deliveryWire(await assignRider(await floorWorkerOf(request, session), id, body)) });
});
