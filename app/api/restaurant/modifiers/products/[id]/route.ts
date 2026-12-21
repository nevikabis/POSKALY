import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantProductModifiersGetContract as READ, restaurantProductModifiersSetContract as SET } from "@/lib/restaurant/contracts";
import { readProductModifierGroups, setProductModifierGroups } from "@/lib/restaurant/modifiers";
import { gateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/modifiers/products/:id — the modifier groups a product offers, in the order the till asks them. */
export const GET = withApi<{ id: string }>(gateOf(READ), async ({ params }) => {
  const { id } = validateParams(params, READ.params);
  return successResponse({ productId: id, groups: await readProductModifierGroups(id) });
});

/** PUT /api/restaurant/modifiers/products/:id — the groups a product offers, set in order (an empty list offers none). */
export const PUT = withApi<{ id: string }>(gateOf(SET), async ({ request, params, session }) => {
  const { id } = validateParams(params, SET.params);
  const body = await validateBody(request, SET.body);
  return successResponse({ productId: id, groups: await setProductModifierGroups(manageActorOf(request, session), id, body.groupIds) });
});
