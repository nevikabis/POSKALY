import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { takeBookingDeposit } from "@/lib/restaurant/booking-deposits";
import { restaurantBookingsDepositContract as DEPOSIT } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/bookings/:id/deposit — a deposit taken as the booking customer's advance (a customer receipt). */
export const POST = withApi<{ id: string }>(gateOf(DEPOSIT), async ({ request, params, session }) => {
  const { id } = validateParams(params, DEPOSIT.params);
  const body = await validateBody(request, DEPOSIT.body);
  return successResponse(await takeBookingDeposit(await floorWorkerOf(request, session), id, body));
});
