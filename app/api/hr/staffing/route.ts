import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { RosterExtraWeekQuery } from "@/lib/hr/roster-extra-schemas";
import { staffingWeek } from "@/lib/hr/staffing";

/**
 * GET /api/hr/staffing?locationId=&week= — people needed against people on,
 * hour by hour, for a branch's week (docs/HRM2_PLAN.md §4.17, Q25): from the
 * same weekday of past weeks' sales on the branch's clock, holidays left out.
 * The sales figures leave the server only with `sales.view`.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:staffing:read", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("staffing");
  const query = validateQuery(request, RosterExtraWeekQuery);
  return successResponse(await staffingWeek(session.user, query));
});
