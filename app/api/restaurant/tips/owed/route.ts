import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantTipsOwedContract as OWED } from "@/lib/restaurant/contracts";
import { gateOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { tipBalancesOwed } from "@/lib/restaurant/tips";

/** GET /api/restaurant/tips/owed — rst-t3 (RST15): who is owed tips now, most owed first. */
export const GET = withApi(gateOf(OWED), async ({ request, session }) => {
  const { operator } = await readerOf(request, session);
  return successResponse(await tipBalancesOwed({ operator }));
});
