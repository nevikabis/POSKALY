import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsTakeOverContract as TAKE_OVER } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { takeOverTab } from "@/lib/restaurant/tab-moves";

/** POST /api/restaurant/tabs/:id/take-over — this register becomes the tab's owner, at the version read. Online only. */
export const POST = withApi<{ id: string }>(gateOf(TAKE_OVER), async ({ request, params, session }) => {
  const { id } = validateParams(params, TAKE_OVER.params);
  const body = await validateBody(request, TAKE_OVER.body);
  return successResponse(tabWire(await takeOverTab(await tabActorOf(request, session), id, body)));
});
