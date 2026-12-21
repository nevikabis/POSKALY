import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { seatBooking } from "@/lib/restaurant/bookings";
import { restaurantBookingsSeatContract as SEAT } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/bookings/:id/seat — the booking's tab opened at its table (the same seat again answers that tab, 200). */
export const POST = withApi<{ id: string }>(gateOf(SEAT), async ({ request, params, session }) => {
  const { id } = validateParams(params, SEAT.params);
  const body = await validateBody(request, SEAT.body);
  const { booking, tab, replayed } = await seatBooking(await floorWorkerOf(request, session), id, body);
  const data = { booking, tab: tabWire(tab) };
  return replayed ? successResponse(data) : createdResponse(data);
});
