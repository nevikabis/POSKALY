import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { SoldOutListQuery, SoldOutMarkAtBody, decodePageKey, encodePageKey } from "@/lib/restaurant/kitchen-contracts";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";
import { listSoldOutPage, markSoldOutAt } from "@/lib/restaurant/sold-out";

/** GET /api/restaurant/kitchen/sold-out?locationId=&cursor= — the items sold out at a branch now, oldest mark first. */
export const GET = withApi(
  {
    auth: "user",
    permission: ["restaurant.kitchen", "restaurant.tables", "restaurant.manage", "pos.access"],
    rateLimit: { action: "restaurant:sold-out:read", preset: "browse" },
  },
  async ({ request, session }) => {
    const query = validateQuery(request, SoldOutListQuery);
    const page = await listSoldOutPage(await tabActorOf(request, session), { locationId: query.locationId, limit: query.limit, after: decodePageKey(query.cursor) });
    return successResponse({ items: page.items, nextCursor: encodePageKey(page.next) });
  },
);

/** POST /api/restaurant/kitchen/sold-out { locationId, productId, variantId? } — marked from the back office, with no ticket. */
export const POST = withApi(
  { auth: "user", permission: ["restaurant.kitchen", "restaurant.manage"], rateLimit: { action: "restaurant:sold-out", preset: "lenient" } },
  async ({ request, session }) => {
    const body = await validateBody(request, SoldOutMarkAtBody);
    const { soldOut, created } = await markSoldOutAt(await tabActorOf(request, session), body);
    return successResponse(soldOut, undefined, created ? 201 : 200);
  },
);
