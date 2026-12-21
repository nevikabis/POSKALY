import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { rosterWeek } from "@/lib/hr/roster";
import { RosterWeekQuery } from "@/lib/hr/roster-schemas";

/**
 * GET /api/hr/roster?locationId=&week=YYYY-MM-DD — a branch's week of shifts
 * (docs/HRM_PLAN.md §4.5, `hr.view`): the people who work there, their
 * shifts, approved leave, holidays and the templates. Drafts only for
 * `hr.manage_roster`. No branch: the viewer's first; no week: this week.
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, RosterWeekQuery);
  return successResponse(await rosterWeek(session.user, { locationId: query.locationId, day: query.week }));
});
