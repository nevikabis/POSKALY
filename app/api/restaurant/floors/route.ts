import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantFloorPlanGetContract as READ, restaurantFloorsCreateContract as CREATE } from "@/lib/restaurant/contracts";
import { createFloor, readFloorPlan } from "@/lib/restaurant/floor-plan";
import { gateOf, setupGateOf, includeInactive, manageActorOf, readerOf } from "@/lib/restaurant/restaurant-route";

/**
 * GET /api/restaurant/floors?locationId=&includeInactive= — a branch's floors in order, each with its tables and
 * sections (the floor plan). A branch the person does not work at is a 403; switched-off ones only to a manager.
 */
export const GET = withApi(gateOf(READ), async ({ request, session }) => {
  const query = validateQuery(request, READ.query);
  const reader = await readerOf(request, session);
  return successResponse(await readFloorPlan(query.locationId, reader.scope, { includeInactive: includeInactive(query.includeInactive, reader) }));
});

/** POST /api/restaurant/floors — a floor added to a branch the manager works at. */
export const POST = withApi(setupGateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createFloor(manageActorOf(request, session), body));
});
