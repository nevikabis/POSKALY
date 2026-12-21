import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { listTimesheets } from "@/lib/hr/timesheets";
import { TimesheetListQuery } from "@/lib/hr/timesheet-schemas";

/**
 * GET /api/hr/timesheets?from=&to=&locationId=&search= — everyone's hours in
 * a period (docs/HRM_PLAN.md §4.4, `hr.view`): worked, overtime, late,
 * absent, what needs a look and how far it is approved. No period: the
 * current monthly pay period.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:timesheets:read", preset: "lenient" } }, async ({ request, session }) => {
  const query = validateQuery(request, TimesheetListQuery);
  return successResponse(await listTimesheets(hrActorOf(request, session), query));
});
