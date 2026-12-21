import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { PositionCursorKey, restaurantModifierGroupsCreateContract as CREATE, restaurantModifierGroupsListContract as LIST } from "@/lib/restaurant/contracts";
import { createModifierGroup, listModifierGroupsWithCounts } from "@/lib/restaurant/modifiers";
import { decodeCursor, encodeCursor, gateOf, manageActorOf } from "@/lib/restaurant/restaurant-route";

/**
 * GET /api/restaurant/modifiers?search=&active=&limit=&cursor= — the business's modifier groups in order, each with its
 * options and how many items offer it, a page at a time. Groups are the business's, not a branch's.
 */
export const GET = withApi(gateOf(LIST), async ({ request }) => {
  const query = validateQuery(request, LIST.query);
  const page = await listModifierGroupsWithCounts({
    limit: query.limit,
    after: decodeCursor(query.cursor, PositionCursorKey),
    search: query.search ?? null,
    active: query.active === undefined ? null : query.active === "true",
  });
  return successResponse({ items: page.groups, nextCursor: page.next ? encodeCursor(page.next) : null });
});

/** POST /api/restaurant/modifiers — a modifier group made with its options. */
export const POST = withApi(gateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createModifierGroup(manageActorOf(request, session), body));
});
