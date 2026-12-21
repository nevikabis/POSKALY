import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsBillContract as BILL } from "@/lib/restaurant/contracts";
import { gateOf, readerOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { tabBill } from "@/lib/restaurant/tab-bill";

/**
 * POST /api/restaurant/tabs/:id/bill — what the tab's sale will charge, worked out by the sale's own pricing and held to
 * its checks (lib/restaurant/tab-bill.ts): an order the payment would refuse for an item is refused here in the same words
 * (400). It reads only: nothing is claimed, sold or kept. Another branch's tab is not found.
 */
export const POST = withApi<{ id: string }>(gateOf(BILL), async ({ request, params, session }) => {
  const { id } = validateParams(params, BILL.params);
  const body = await validateBody(request, BILL.body);
  const { operator } = await readerOf(request, session);
  return successResponse(await tabBill({ operator }, id, body));
});
