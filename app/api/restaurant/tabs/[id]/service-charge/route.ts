import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsServiceChargeContract as WAIVE } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { setServiceChargeWaived } from "@/lib/restaurant/service-charge";

/** POST /api/restaurant/tabs/:id/service-charge — rst-t3 (RST8): waive the tab's service charge, or take it again (`restaurant.manage`). */
export const POST = withApi<{ id: string }>(gateOf(WAIVE), async ({ request, params, session }) => {
  const { id } = validateParams(params, WAIVE.params);
  const body = await validateBody(request, WAIVE.body);
  return successResponse(tabWire(await setServiceChargeWaived(await floorWorkerOf(request, session), id, body)));
});
