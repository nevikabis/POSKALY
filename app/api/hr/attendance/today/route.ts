import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { attendanceToday } from "@/lib/hr/attendance";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { rosterBranches } from "@/lib/hr/roster";
import { TodayQuery } from "@/lib/hr/timesheet-schemas";

/**
 * GET /api/hr/attendance/today?locationId= — a branch's people today
 * (docs/HRM_PLAN.md §4.4, `hr.view`): who is in, on a break, not in yet,
 * late, absent or away, on the branch's clock. No branch: the viewer's first.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:attendance:today", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, TodayQuery);
  const actor = hrActorOf(request, session);
  const branches = await rosterBranches(actor.scope);
  const locationId = query.locationId ?? branches[0]?._id;
  if (!locationId) return successResponse({ locationId: null, timeZone: null, day: null, now: new Date().toISOString(), branches, rows: [] });
  return successResponse(await attendanceToday(actor, { locationId, branches }));
});
