import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { markBookingNoShow } from "@/lib/restaurant/bookings";
import { restaurantBookingsNoShowContract as NO_SHOW } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/bookings/:id/no-show — marked a no-show (15 minutes after its time at the earliest). */
export const POST = withApi<{ id: string }>(gateOf(NO_SHOW), async ({ request, params, session }) => {
  const { id } = validateParams(params, NO_SHOW.params);
  return successResponse(await markBookingNoShow(await floorWorkerOf(request, session), id));
});
