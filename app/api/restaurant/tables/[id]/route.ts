import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTablesUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { updateTable } from "@/lib/restaurant/floor-plan";
import { setupGateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** PATCH /api/restaurant/tables/:id — a table changed, moved to another floor of its branch, or switched off. */
export const PATCH = withApi<{ id: string }>(setupGateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateTable(manageActorOf(request, session), id, body));
});
