import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsCancelContract as CANCEL } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { cancelTab } from "@/lib/restaurant/tab-moves";

/**
 * POST /api/restaurant/tabs/:id/cancel — a tab cancelled and its items voided; items sent to the kitchen take a reason
 * and `pos.void` (or a colleague's PIN) and send a void ticket.
 */
export const POST = withApi<{ id: string }>(gateOf(CANCEL), async ({ request, params, session }) => {
  const { id } = validateParams(params, CANCEL.params);
  const body = await validateBody(request, CANCEL.body);
  const { tab, tickets } = await cancelTab(await tabActorOf(request, session), id, body);
  return successResponse({ tab: tabWire(tab), tickets });
});
