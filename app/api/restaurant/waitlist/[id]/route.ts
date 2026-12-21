import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantWaitlistUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { updateWaitlistEntry } from "@/lib/restaurant/waitlist";

/** PATCH /api/restaurant/waitlist/:id — a party still waiting changed. */
export const PATCH = withApi<{ id: string }>(gateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(await updateWaitlistEntry(await floorWorkerOf(request, session), id, body));
});
