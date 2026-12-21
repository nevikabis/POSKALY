import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { checkWeek } from "@/lib/hr/roster";
import { RosterWeekBody } from "@/lib/hr/roster-schemas";

/**
 * GET /api/hr/roster/check?locationId=&week= — what publishing the week would
 * meet (§4.5, `hr.manage_roster`): `blocking` overlaps and `warnings`, each
 * `{ kind, params, message }`, and how many drafts there are.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_roster" }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, RosterWeekBody);
  return successResponse(await checkWeek(session.user, { locationId: query.locationId, day: query.week }));
});
