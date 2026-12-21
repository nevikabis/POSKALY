import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { restaurantOptionIngredientsGetContract as GET_LINES, restaurantOptionIngredientsSetContract as SET_LINES } from "@/lib/restaurant/contracts";
import { assertRestaurant } from "@/lib/restaurant/port-deps";
import { gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { readOptionIngredients, saveOptionIngredients } from "@/lib/recipes/recipe-store";

/**
 * rst-t2 (posmic restaurant routes, CG-32): GET /api/restaurant/modifiers/:id/ingredients — each option of the group
 * with what it takes from the shelves per unit of its line; PUT sets the options named.
 */
export const GET = withApi<{ id: string }>(gateOf(GET_LINES), async ({ params, permissions }) => {
  await assertRestaurant();
  const { id } = validateParams(params, GET_LINES.params);
  return successResponse(await readOptionIngredients(id, { canViewCost: hasPermission(permissions, "products.view_cost") }));
});

export const PUT = withApi<{ id: string }>(gateOf(SET_LINES), async ({ request, params, session, permissions }) => {
  await assertRestaurant();
  const { id } = validateParams(params, SET_LINES.params);
  const body = await validateBody(request, SET_LINES.body);
  return successResponse(
    await saveOptionIngredients(id, body, { audit: createAuditContext(request, session), canViewCost: hasPermission(permissions, "products.view_cost") }),
  );
});
