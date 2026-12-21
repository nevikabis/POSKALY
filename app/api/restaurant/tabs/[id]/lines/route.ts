import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsAddContract as ADD } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { addTabLines } from "@/lib/restaurant/tab-lines";

/** POST /api/restaurant/tabs/:id/lines — more items taken on a tab, each priced with its options as it stands now. */
export const POST = withApi<{ id: string }>(gateOf(ADD), async ({ request, params, session }) => {
  const { id } = validateParams(params, ADD.params);
  const body = await validateBody(request, ADD.body);
  return successResponse(tabWire(await addTabLines(await tabActorOf(request, session), id, body)));
});
