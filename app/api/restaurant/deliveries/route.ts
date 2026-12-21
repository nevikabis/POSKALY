import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantDeliveriesBoardContract as BOARD, restaurantDeliveriesCreateContract as CREATE } from "@/lib/restaurant/contracts";
import { createDelivery, listDeliveryBoard } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf, tabActorOf, tabWire } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/deliveries?locationId= — rst-t4 (posmic CG-35): the branch's Deliveries board. */
export const GET = withApi(gateOf(BOARD), async ({ request, session }) => {
  const query = validateQuery(request, BOARD.query);
  const deliveries = await listDeliveryBoard(await floorWorkerOf(request, session), query.locationId);
  return successResponse({ deliveries: deliveries.map(deliveryWire) });
});

/**
 * POST /api/restaurant/deliveries — a delivery order (or a pickup taken ahead) taken at the till: its tab opened with its
 * items, the delivery beside it. The same `clientRequestId` again answers the order it took, with 200.
 */
export const POST = withApi(gateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  const { delivery, tab, replayed } = await createDelivery(await tabActorOf(request, session), body);
  const answer = { delivery: deliveryWire(delivery), tab: tabWire(tab), replayed };
  return replayed ? successResponse(answer) : createdResponse(answer);
});
