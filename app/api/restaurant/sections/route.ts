import { assertLocationAccess } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { restaurantSectionsCreateContract as CREATE, restaurantSectionsListContract as LIST } from "@/lib/restaurant/contracts";
import { gateOf, setupGateOf, includeInactive, manageActorOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { createSection, sectionsOfBranch } from "@/lib/restaurant/sections";

/**
 * GET /api/restaurant/sections?locationId=&includeInactive= — a branch's sections with their tables. The service reads
 * any branch it is given, so the branch scope is checked here: a branch the person does not work at is a 403.
 */
export const GET = withApi(gateOf(LIST), async ({ request, session }) => {
  const query = validateQuery(request, LIST.query);
  const reader = await readerOf(request, session);
  assertLocationAccess(reader.scope, query.locationId);
  return successResponse({ locationId: query.locationId, sections: await sectionsOfBranch(query.locationId, { includeInactive: includeInactive(query.includeInactive, reader) }) });
});

/** POST /api/restaurant/sections — a section added to a floor of a branch the manager works at. */
export const POST = withApi(setupGateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createSection(manageActorOf(request, session), body));
});
