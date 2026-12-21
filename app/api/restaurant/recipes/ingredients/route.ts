import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { restaurantRecipeIngredientsContract as INGREDIENTS } from "@/lib/restaurant/contracts";
import { assertRecipesOffered } from "@/lib/recipes/recipe-access";
import { gateOf } from "@/lib/restaurant/restaurant-route";
import { searchIngredients } from "@/lib/recipes/recipe-store";

/** rst-t2: GET /api/restaurant/recipes/ingredients?search=&ids=&limit= — the stock items a recipe or an option can take. */
export const GET = withApi(gateOf(INGREDIENTS), async ({ request, permissions }) => {
  await assertRecipesOffered();
  const query = validateQuery(request, INGREDIENTS.query);
  const ids = query.ids ? query.ids.split(",").map((id) => id.trim()).filter(Boolean) : null;
  const items = await searchIngredients({ search: query.search ?? null, ids, limit: query.limit ?? null }, { canViewCost: hasPermission(permissions, "products.view_cost") });
  return successResponse({ items });
});
