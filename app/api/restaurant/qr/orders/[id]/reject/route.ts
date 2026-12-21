import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantQrRejectContract as REJECT } from "@/lib/restaurant/contracts";
import { rejectQrOrder } from "@/lib/restaurant/qr-orders";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/qr/orders/:id/reject — rst-t6: a waiting QR order rejected with the reason the guest reads. */
export const POST = withApi<{ id: string }>(gateOf(REJECT), async ({ request, params, session }) => {
  const { id } = validateParams(params, REJECT.params);
  const body = await validateBody(request, REJECT.body);
  return successResponse(await rejectQrOrder(await floorWorkerOf(request, session), id, body));
});
