import { scopeOf } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { readBranchChanges } from "@/lib/restaurant/change-counter";
import { restaurantChangesContract as CHANGES } from "@/lib/restaurant/contracts";
import { kitchenCallerOf } from "@/lib/restaurant/kitchen-request";

/**
 * GET /api/restaurant/changes?locationId=&since= — the branch's restaurant change counter (D6): the tables view and the
 * kitchen display poll it and reload when `seq` moved. `changed` says whether it moved past `since` (true without one).
 *
 * Who may poll: a signed-in person holding one of the contract's keys, or a paired kitchen screen (by its cookie, for
 * its own branch alone): the kitchen display is a screen, not a person, so the counter it polls is open to it as the
 * kitchen's other reads are (lib/restaurant/kitchen-request.ts). Anyone else gets a 401 before the query is read.
 */
export const GET = withApi({ auth: "optional" }, async ({ request, session }) => {
  const caller = await kitchenCallerOf(request, session, CHANGES.permission, CHANGES.rateLimit);
  const query = validateQuery(request, CHANGES.query);
  const counter = await readBranchChanges(scopeOf(caller.operator), query.locationId);
  return successResponse({ ...counter, changed: query.since === undefined || counter.seq !== query.since });
});
