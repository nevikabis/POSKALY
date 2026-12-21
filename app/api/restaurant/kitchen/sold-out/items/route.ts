import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { SoldOutSearchQuery } from "@/lib/restaurant/kitchen-contracts";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";
import { searchSoldOutCandidates } from "@/lib/restaurant/sold-out";

/**
 * GET /api/restaurant/kitchen/sold-out/items?locationId=&search=&limit= — the products on sale (not already sold out at
 * the branch) whose name holds the search: what "Mark sold out" on Restaurant → Menu availability offers. A cook or a
 * manager, signed in; the catalogue's own list (`/api/products`) needs a key a cook does not hold.
 */
export const GET = withApi(
  { auth: "user", permission: ["restaurant.kitchen", "restaurant.manage"], rateLimit: { action: "restaurant:sold-out:read", preset: "browse" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SoldOutSearchQuery);
    return successResponse({ items: await searchSoldOutCandidates(await tabActorOf(request, session), query) });
  },
);
