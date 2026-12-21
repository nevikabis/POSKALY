import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantQrAcknowledgeCallContract as ACK } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { acknowledgeTableCall } from "@/lib/restaurant/table-calls";

/** POST /api/restaurant/qr/calls/:id/acknowledge — rst-t6: a guest's call answered; the table's bell stops. */
export const POST = withApi<{ id: string }>(gateOf(ACK), async ({ request, params, session }) => {
  const { id } = validateParams(params, ACK.params);
  return successResponse(await acknowledgeTableCall(await floorWorkerOf(request, session), id));
});
