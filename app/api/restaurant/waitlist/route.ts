import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantWaitlistCreateContract as CREATE, restaurantWaitlistListContract as LIST } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";
import { addToWaitlist, listWaitlist } from "@/lib/restaurant/waitlist";

/** GET /api/restaurant/waitlist?locationId=&status=waiting|all — a branch's waitlist, in arrival order (one page). */
export const GET = withApi(gateOf(LIST), async ({ request, session }) => {
  const query = validateQuery(request, LIST.query);
  const items = await listWaitlist(await floorWorkerOf(request, session), {
    locationId: query.locationId,
    statuses: query.status === "all" ? ["waiting", "seated", "left", "cancelled"] : ["waiting"],
    limit: query.limit,
  });
  return successResponse({ items, nextCursor: null });
});

/** POST /api/restaurant/waitlist — a party put on the waitlist. */
export const POST = withApi(gateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await addToWaitlist(await floorWorkerOf(request, session), body));
});
