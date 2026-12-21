import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { requireBooking, updateBooking } from "@/lib/restaurant/bookings";
import { restaurantBookingsGetContract as GET_ONE, restaurantBookingsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/bookings/:id — one booking. */
export const GET = withApi<{ id: string }>(gateOf(GET_ONE), async ({ request, params, session }) => {
  const { id } = validateParams(params, GET_ONE.params);
  return successResponse(await requireBooking(await floorWorkerOf(request, session), id));
});

/** PATCH /api/restaurant/bookings/:id — a booking still expected changed (409 when no longer booked, or on overlap). */
export const PATCH = withApi<{ id: string }>(gateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateBooking(await floorWorkerOf(request, session), id, body));
});
