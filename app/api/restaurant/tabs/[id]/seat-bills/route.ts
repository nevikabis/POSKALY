import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantTabsSeatBillsContract as BILLS } from "@/lib/restaurant/contracts";
import { gateOf, readerOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { tabSeatBills } from "@/lib/restaurant/tab-parts";

/** GET /api/restaurant/tabs/:id/seat-bills?sharedSeats=1,2 — rst-t3 (CG-17): each seat's part of the bill, due or paid. */
export const GET = withApi<{ id: string }>(gateOf(BILLS), async ({ request, params, session }) => {
  const { id } = validateParams(params, BILLS.params);
  const query = validateQuery(request, BILLS.query);
  const { operator } = await readerOf(request, session);
  const sharedSeats = query.sharedSeats ? query.sharedSeats.split(",").map(Number) : null;
  return successResponse(await tabSeatBills({ operator }, id, { sharedSeats }));
});
