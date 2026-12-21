import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { cancelBooking } from "@/lib/restaurant/bookings";
import { restaurantBookingsCancelContract as CANCEL } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/bookings/:id/cancel — a booking cancelled; a held deposit is owed back or kept (Settings → Restaurant). */
export const POST = withApi<{ id: string }>(gateOf(CANCEL), async ({ request, params, session }) => {
  const { id } = validateParams(params, CANCEL.params);
  const body = await validateBody(request, CANCEL.body);
  return successResponse(await cancelBooking(await floorWorkerOf(request, session), id, body));
});
