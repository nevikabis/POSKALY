import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";
import { clearSoldOut } from "@/lib/restaurant/sold-out";

type Params = { id: string };

/** POST /api/restaurant/kitchen/sold-out/:id/clear — the item is on sale again (one already cleared is answered as it is). */
export const POST = withApi<Params>(
  { auth: "user", permission: ["restaurant.kitchen", "restaurant.manage"], rateLimit: { action: "restaurant:sold-out", preset: "lenient" } },
  async ({ request, session, params }) => successResponse(await clearSoldOut(await tabActorOf(request, session), String(params.id).toLowerCase())),
);
