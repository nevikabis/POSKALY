import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsSeatsContract as SEATS } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { setLineSeats } from "@/lib/restaurant/tab-parts";

/** POST /api/restaurant/tabs/:id/seats — rst-t3 (CG-17): the tab's items given their seats (null: shared by the table). */
export const POST = withApi<{ id: string }>(gateOf(SEATS), async ({ request, params, session }) => {
  const { id } = validateParams(params, SEATS.params);
  const body = await validateBody(request, SEATS.body);
  return successResponse(tabWire(await setLineSeats(await tabActorOf(request, session), id, body)));
});
