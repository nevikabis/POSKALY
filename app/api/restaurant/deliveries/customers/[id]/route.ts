import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantDeliveriesLastAddressContract as LAST } from "@/lib/restaurant/contracts";
import { lastDeliveryDetails } from "@/lib/restaurant/deliveries";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/deliveries/customers/:id — rst-t4: the customer's last delivery details, for the order form. */
export const GET = withApi<{ id: string }>(gateOf(LAST), async ({ request, params, session }) => {
  const { id } = validateParams(params, LAST.params);
  return successResponse(await lastDeliveryDetails(await floorWorkerOf(request, session), id));
});
