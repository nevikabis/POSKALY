import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { refundBookingDeposit } from "@/lib/restaurant/booking-deposits";
import { restaurantBookingsDepositRefundContract as REFUND } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/bookings/:id/deposit/refund — an owed (or held, not seated) deposit paid back. */
export const POST = withApi<{ id: string }>(gateOf(REFUND), async ({ request, params, session }) => {
  const { id } = validateParams(params, REFUND.params);
  const body = await validateBody(request, REFUND.body);
  return successResponse(await refundBookingDeposit(await floorWorkerOf(request, session), id, body));
});
