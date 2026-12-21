import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantQrConfirmContract as CONFIRM } from "@/lib/restaurant/contracts";
import { confirmQrOrder } from "@/lib/restaurant/qr-orders";
import { floorWorkerOf, gateOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/qr/orders/:id/confirm — rst-t6: a waiting QR order joins the table's tab and goes to the kitchen. */
export const POST = withApi<{ id: string }>(gateOf(CONFIRM), async ({ request, params, session }) => {
  const { id } = validateParams(params, CONFIRM.params);
  const result = await confirmQrOrder(await floorWorkerOf(request, session), id);
  return successResponse({ order: result.order, tab: tabWire(result.tab), tickets: result.tickets, replayed: result.replayed });
});
