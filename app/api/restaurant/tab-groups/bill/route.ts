import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantTabGroupsBillContract as BILL } from "@/lib/restaurant/contracts";
import { gateOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { tabGroupBill } from "@/lib/restaurant/tab-parts";

/** GET /api/restaurant/tab-groups/bill?tabIds=a,b — rst-t3: the bills of tabs to pay together. */
export const GET = withApi(gateOf(BILL), async ({ request, session }) => {
  const query = validateQuery(request, BILL.query);
  const { operator } = await readerOf(request, session);
  return successResponse(await tabGroupBill({ operator }, query.tabIds.split(",")));
});
