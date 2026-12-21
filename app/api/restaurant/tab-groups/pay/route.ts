import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { restaurantTabGroupsPayContract as PAY } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf } from "@/lib/restaurant/restaurant-route";
import { payTabGroup } from "@/lib/restaurant/tab-parts";

/** POST /api/restaurant/tab-groups/pay — rst-t3: several tabs paid together, one sale each, the tenders spread over their bills. */
export const POST = withApi(gateOf(PAY), async ({ request, session }) => {
  const body = await validateBody(request, PAY.body);
  return createdResponse(await payTabGroup(await tabActorOf(request, session), await posActorOf(request, session), body));
});
