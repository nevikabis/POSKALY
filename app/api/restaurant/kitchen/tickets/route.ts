import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { kitchenClockAt, listKitchenTicketsPage } from "@/lib/restaurant/kitchen";
import { KitchenTicketsQuery, decodePageKey, encodePageKey } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

/**
 * GET /api/restaurant/kitchen/tickets?locationId=&stationId=&status=&tabId=&saleId=&cursor= — a branch's kitchen
 * tickets, oldest first, one page at a time (the board: those not yet served), with the branch's kitchen clock (its time
 * zone, today, and "Late after" as age limits). A cook, the floor, or a paired kitchen screen of the branch.
 */
export const GET = withApi(
  { auth: "optional" },
  async ({ request, session }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.board);
    const query = validateQuery(request, KitchenTicketsQuery);
    const page = await listKitchenTicketsPage(caller, {
      locationId: query.locationId,
      stationId: query.stationId ?? null,
      tabId: query.tabId ?? null,
      saleId: query.saleId ?? null,
      status: query.status ?? "active",
      limit: query.limit,
      after: decodePageKey(query.cursor),
    });
    return successResponse({ items: page.tickets, nextCursor: encodePageKey(page.next), clock: await kitchenClockAt(query.locationId) });
  },
);
