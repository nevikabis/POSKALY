import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsChangeLineContract as CHANGE } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { changeTabLine } from "@/lib/restaurant/tab-lines";

/**
 * PATCH /api/restaurant/tabs/:id/lines/:lineId — an item not yet sent changed (how many, its options, note, held,
 * course); one sent to the kitchen answers 409 and is voided instead.
 */
export const PATCH = withApi<{ id: string; lineId: string }>(gateOf(CHANGE), async ({ request, params, session }) => {
  const { id, lineId } = validateParams(params, CHANGE.params);
  const body = await validateBody(request, CHANGE.body);
  return successResponse(tabWire(await changeTabLine(await tabActorOf(request, session), id, lineId, body)));
});
