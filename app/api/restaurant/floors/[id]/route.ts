import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantFloorsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { updateFloor } from "@/lib/restaurant/floor-plan";
import { setupGateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** PATCH /api/restaurant/floors/:id — a floor renamed, reordered or switched off (its branch the manager's). */
export const PATCH = withApi<{ id: string }>(setupGateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateFloor(manageActorOf(request, session), id, body));
});
