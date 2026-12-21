import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantStationsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { setupGateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { updateStation } from "@/lib/restaurant/stations";

/** PATCH /api/restaurant/stations/:id — a station changed, rerouted (its categories replaced) or switched off. */
export const PATCH = withApi<{ id: string }>(setupGateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateStation(manageActorOf(request, session), id, body));
});
