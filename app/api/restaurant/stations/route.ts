import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantKitchenSetupGetContract as READ, restaurantStationsCreateContract as CREATE } from "@/lib/restaurant/contracts";
import { gateOf, setupGateOf, includeInactive, manageActorOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { createStation, readKitchenSetup } from "@/lib/restaurant/stations";

/**
 * GET /api/restaurant/stations?locationId=&includeInactive= — a branch's kitchen stations in order with their
 * categories, and Settings → Restaurant's kitchen rules (accept step, "Late after", courses, time zone).
 */
export const GET = withApi(gateOf(READ), async ({ request, session }) => {
  const query = validateQuery(request, READ.query);
  const reader = await readerOf(request, session);
  return successResponse(await readKitchenSetup(query.locationId, reader.scope, { includeInactive: includeInactive(query.includeInactive, reader) }));
});

/** POST /api/restaurant/stations — a kitchen station added to a branch the manager works at. */
export const POST = withApi(setupGateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createStation(manageActorOf(request, session), body));
});
