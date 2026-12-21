import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantFloorsLayoutContract as LAYOUT } from "@/lib/restaurant/contracts";
import { saveFloorLayout } from "@/lib/restaurant/floor-plan";
import { setupGateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/**
 * PUT /api/restaurant/floors/:id/layout — where a floor's tables sit, saved at once (the floor plan editor's save).
 * Every table named must be on the floor; the others keep their place.
 */
export const PUT = withApi<{ id: string }>(setupGateOf(LAYOUT), async ({ request, params, session }) => {
  const { id } = validateParams(params, LAYOUT.params);
  const body = await validateBody(request, LAYOUT.body);
  return successResponse(await saveFloorLayout(manageActorOf(request, session), id, body.tables));
});
