import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantWaitlistSeatContract as SEAT } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { seatWaitlistEntry } from "@/lib/restaurant/waitlist";

/** POST /api/restaurant/waitlist/:id/seat — a waiting party's tab opened (the same seat again answers that tab, 200). */
export const POST = withApi<{ id: string }>(gateOf(SEAT), async ({ request, params, session }) => {
  const { id } = validateParams(params, SEAT.params);
  const body = await validateBody(request, SEAT.body);
  const { entry, tab, replayed } = await seatWaitlistEntry(await floorWorkerOf(request, session), id, body);
  const data = { entry, tab: tabWire(tab) };
  return replayed ? successResponse(data) : createdResponse(data);
});
