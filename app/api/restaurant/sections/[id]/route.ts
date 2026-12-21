import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantSectionsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { setupGateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { updateSection } from "@/lib/restaurant/sections";

/** PATCH /api/restaurant/sections/:id — a section renamed, moved, switched off or given its tables. */
export const PATCH = withApi<{ id: string }>(setupGateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateSection(manageActorOf(request, session), id, body));
});
