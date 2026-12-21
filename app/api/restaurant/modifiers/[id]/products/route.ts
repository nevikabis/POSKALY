import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { NameCursorKey, restaurantModifierGroupCandidatesContract as CANDIDATES, restaurantModifierGroupProductsContract as BULK } from "@/lib/restaurant/contracts";
import { listModifierGroupCandidates, setModifierGroupProducts } from "@/lib/restaurant/modifiers";
import { decodeCursor, encodeCursor, gateOf, manageActorOf, validateParams } from "@/lib/restaurant/restaurant-route";

/**
 * GET /api/restaurant/modifiers/:id/products?categoryId=&search=&limit=&cursor= — the items the group can go on, by
 * name, each saying whether it does (the "Add to items" dialog reads every page).
 */
export const GET = withApi<{ id: string }>(gateOf(CANDIDATES), async ({ request, params }) => {
  const { id } = validateParams(params, CANDIDATES.params);
  const query = validateQuery(request, CANDIDATES.query);
  const page = await listModifierGroupCandidates(id, {
    categoryId: query.categoryId ?? null,
    search: query.search ?? null,
    limit: query.limit,
    after: decodeCursor(query.cursor, NameCursorKey),
  });
  return successResponse({ items: page.items, nextCursor: page.next ? encodeCursor(page.next) : null });
});

/** POST /api/restaurant/modifiers/:id/products — the group put on many items at once, or taken off them. */
export const POST = withApi<{ id: string }>(gateOf(BULK), async ({ request, params, session }) => {
  const { id } = validateParams(params, BULK.params);
  const body = await validateBody(request, BULK.body);
  return successResponse(
    await setModifierGroupProducts(manageActorOf(request, session), id, { action: body.action, productIds: body.productIds ?? null, categoryId: body.categoryId ?? null }),
  );
});
