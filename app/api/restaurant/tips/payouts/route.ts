import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantTipsPayoutsCreateContract as CREATE, restaurantTipsPayoutsListContract as LIST } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { listTipPayouts, payTips } from "@/lib/restaurant/tips";

/** GET /api/restaurant/tips/payouts?staffId= — rst-t3 (RST15): tip payouts, newest first. */
export const GET = withApi(gateOf(LIST), async ({ request, session }) => {
  const query = validateQuery(request, LIST.query);
  const { operator } = await readerOf(request, session);
  return successResponse(await listTipPayouts({ operator }, { staffId: query.staffId ?? null, limit: query.limit }));
});

/** POST /api/restaurant/tips/payouts — rst-t3 (RST15): tips paid out to a staff member, from the drawer named (a cash-out) or the branch's cash. */
export const POST = withApi(gateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  const result = await payTips(await floorWorkerOf(request, session), body);
  return result.replayed ? successResponse(result) : createdResponse(result);
});
