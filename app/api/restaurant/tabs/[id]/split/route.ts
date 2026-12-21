import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsSplitContract as SPLIT } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { splitTab } from "@/lib/restaurant/tab-moves";

/** POST /api/restaurant/tabs/:id/split — items split off into a new tab of the same owner (a bill split by items). */
export const POST = withApi<{ id: string }>(gateOf(SPLIT), async ({ request, params, session }) => {
  const { id } = validateParams(params, SPLIT.params);
  const body = await validateBody(request, SPLIT.body);
  const { from, to } = await splitTab(await tabActorOf(request, session), id, body);
  return successResponse({ from: tabWire(from), to: tabWire(to) });
});
