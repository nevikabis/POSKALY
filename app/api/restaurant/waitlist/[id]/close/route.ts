import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantWaitlistCloseContract as CLOSE } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { closeWaitlistEntry } from "@/lib/restaurant/waitlist";

/** POST /api/restaurant/waitlist/:id/close — a party left, or is taken off the list. */
export const POST = withApi<{ id: string }>(gateOf(CLOSE), async ({ request, params, session }) => {
  const { id } = validateParams(params, CLOSE.params);
  const body = await validateBody(request, CLOSE.body);
  return successResponse(await closeWaitlistEntry(await floorWorkerOf(request, session), id, body));
});
