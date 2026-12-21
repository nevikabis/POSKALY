import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { restaurantRecipesGetContract as GET_RECIPES, restaurantRecipesSetContract as SET_RECIPES } from "@/lib/restaurant/contracts";
import { assertRecipesOffered } from "@/lib/recipes/recipe-access";
import { gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { readProductRecipes, saveProductRecipes } from "@/lib/recipes/recipe-store";

/**
 * rst-t2 (posmic apps/api/src/modules/recipes/routes.ts): GET /api/restaurant/recipes/:id — a product's recipes with what
 * a portion takes and, for a viewer who may see cost, a portion's cost now. PUT — every recipe the product keeps (an
 * empty list: it is no longer made), pinned to the version read (412 when written since).
 */
export const GET = withApi<{ id: string }>(gateOf(GET_RECIPES), async ({ params, permissions }) => {
  await assertRecipesOffered();
  const { id } = validateParams(params, GET_RECIPES.params);
  return successResponse(await readProductRecipes(id, { canViewCost: hasPermission(permissions, "products.view_cost") }));
});

export const PUT = withApi<{ id: string }>(gateOf(SET_RECIPES), async ({ request, params, session, permissions }) => {
  await assertRecipesOffered();
  const { id } = validateParams(params, SET_RECIPES.params);
  const body = await validateBody(request, SET_RECIPES.body);
  return successResponse(
    await saveProductRecipes(id, body, { audit: createAuditContext(request, session), canViewCost: hasPermission(permissions, "products.view_cost") }),
  );
});
