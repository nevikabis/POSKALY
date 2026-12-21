import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { listRecentlyServedTickets } from "@/lib/restaurant/kitchen";
import { KitchenRecallQuery, decodePageKey, encodePageKey } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

/** GET /api/restaurant/kitchen/tickets/recall?locationId=&stationId=&cursor= — the branch's tickets served lately, the last first. */
export const GET = withApi(
  { auth: "optional" },
  async ({ request, session }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.read);
    const query = validateQuery(request, KitchenRecallQuery);
    const page = await listRecentlyServedTickets(caller, { locationId: query.locationId, stationId: query.stationId ?? null, limit: query.limit, after: decodePageKey(query.cursor) });
    return successResponse({ items: page.tickets, nextCursor: encodePageKey(page.next) });
  },
);
