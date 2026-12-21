import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantDeliveriesGetContract as GET_ONE, restaurantDeliveriesUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { amountsToCollect, getDelivery, updateDelivery } from "@/lib/restaurant/deliveries";
import { deliveryWire } from "@/lib/restaurant/delivery-route";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/deliveries/:id — rst-t4: one delivery, for the dispatcher or its own rider, with what it collects. */
export const GET = withApi<{ id: string }>(gateOf(GET_ONE), async ({ request, params, session }) => {
  const { id } = validateParams(params, GET_ONE.params);
  const actor = await floorWorkerOf(request, session);
  const delivery = await getDelivery(actor, id);
  const collect = (await amountsToCollect(actor, [delivery])).get(delivery.id) ?? null;
  return successResponse({ delivery: deliveryWire(delivery), collect });
});

/** PATCH /api/restaurant/deliveries/:id — who it is for and where, its fee, and its time while it still waits. */
export const PATCH = withApi<{ id: string }>(gateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse({ delivery: deliveryWire(await updateDelivery(await floorWorkerOf(request, session), id, body)) });
});
