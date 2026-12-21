import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantDeliveriesFireContract as FIRE } from "@/lib/restaurant/contracts";
import { fireDeliveryNow } from "@/lib/restaurant/deliveries";
import { deliveryWire, ticketCount } from "@/lib/restaurant/delivery-route";
import { gateOf, tabActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/deliveries/:id/fire — rst-t4: "Send now": an order for later goes to the kitchen before its time. */
export const POST = withApi<{ id: string }>(gateOf(FIRE), async ({ request, params, session }) => {
  const { id } = validateParams(params, FIRE.params);
  const { delivery, tickets } = await fireDeliveryNow(await tabActorOf(request, session), id);
  return successResponse({ delivery: deliveryWire(delivery), tickets: ticketCount(tickets) });
});
