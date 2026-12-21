import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantModifierGroupsGetContract as READ, restaurantModifierGroupsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { getModifierGroup, updateModifierGroup } from "@/lib/restaurant/modifiers";
import { gateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/modifiers/:id — one modifier group with its options. */
export const GET = withApi<{ id: string }>(gateOf(READ), async ({ params }) => {
  const { id } = validateParams(params, READ.params);
  return successResponse(await getModifierGroup(id));
});

/** PUT /api/restaurant/modifiers/:id — a group and its options changed; an option left out is switched off. */
export const PUT = withApi<{ id: string }>(gateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateModifierGroup(manageActorOf(request, session), id, body));
});
