import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantDeliveriesMoveContract as MOVE } from "@/lib/restaurant/contracts";
import { moveDelivery } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/**
 * POST /api/restaurant/deliveries/:id/move — rst-t4: the order's next step (ready, out for delivery, delivered, failed,
 * cancelled). Its rider makes their own picked up, delivered and failed; the floor every step.
 */
export const POST = withApi<{ id: string }>(gateOf(MOVE), async ({ request, params, session }) => {
  const { id } = validateParams(params, MOVE.params);
  const body = await validateBody(request, MOVE.body);
  return successResponse({ delivery: deliveryWire(await moveDelivery(await floorWorkerOf(request, session), id, body)) });
});
