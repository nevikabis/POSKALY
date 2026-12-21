import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantTabsListContract as LIST, restaurantTabsOpenContract as OPEN, TimeCursorKey } from "@/lib/restaurant/contracts";
import { decodeCursor, encodeCursor, gateOf, readerOf, tabActorOf, tabWire } from "@/lib/restaurant/restaurant-route";
import { openTab } from "@/lib/restaurant/tab-lines";
import { listOpenTabsPage } from "@/lib/restaurant/tab-store";

/**
 * GET /api/restaurant/tabs?locationId=&tableId=&limit=&cursor= — a branch's open tabs, oldest first, with their totals
 * (the floor's view). A branch the person does not work at is a 403.
 */
export const GET = withApi(gateOf(LIST), async ({ request, session }) => {
  const query = validateQuery(request, LIST.query);
  const { operator } = await readerOf(request, session);
  const page = await listOpenTabsPage({ operator }, { locationId: query.locationId, tableId: query.tableId ?? null, limit: query.limit, after: decodeCursor(query.cursor, TimeCursorKey) });
  return successResponse({ items: page.tabs, nextCursor: page.next ? encodeCursor(page.next) : null });
});

/**
 * POST /api/restaurant/tabs — a tab opened, with or without items; the register opening it (the `X-Register-Id`
 * header, else `registerId`) owns it. The same `clientRequestId` again answers the tab it opened, with 200.
 */
export const POST = withApi(gateOf(OPEN), async ({ request, session }) => {
  const body = await validateBody(request, OPEN.body);
  const { tab, replayed } = await openTab(await tabActorOf(request, session), body);
  return replayed ? successResponse(tabWire(tab)) : createdResponse(tabWire(tab));
});
