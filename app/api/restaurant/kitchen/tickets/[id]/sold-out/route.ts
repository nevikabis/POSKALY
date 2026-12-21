import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { SoldOutMarkBody } from "@/lib/restaurant/kitchen-contracts";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";
import { markSoldOut } from "@/lib/restaurant/sold-out";

type Params = { id: string };

/**
 * POST /api/restaurant/kitchen/tickets/:id/sold-out { productId, variantId? } — the board marks an item sold out at the
 * ticket's branch until its service day ends (201), or answers the mark that stands (200). A cook or a manager,
 * signed in (the mark names who made it).
 */
export const POST = withApi<Params>(
  { auth: "user", permission: ["restaurant.kitchen", "restaurant.manage"], rateLimit: { action: "restaurant:sold-out", preset: "lenient" } },
  async ({ request, session, params }) => {
    const body = await validateBody(request, SoldOutMarkBody);
    const { soldOut, created } = await markSoldOut(await tabActorOf(request, session), String(params.id).toLowerCase(), body);
    return successResponse(soldOut, undefined, created ? 201 : 200);
  },
);
