import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { employeeTimesheet } from "@/lib/hr/timesheets";
import { PeriodQuery } from "@/lib/hr/timesheet-schemas";

/**
 * GET /api/hr/timesheets/employees/:id?from=&to= — one person's period day by
 * day, with every time entry (docs/HRM_PLAN.md §4.4, `hr.view`): a timesheet,
 * and their file's Time tab. Someone the viewer may not see is 404.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:timesheets:read", preset: "lenient" } },
  async ({ request, session, params }) => {
    const query = validateQuery(request, PeriodQuery);
    return successResponse(await employeeTimesheet(hrActorOf(request, session), { employeeId: params.id, ...query }));
  },
);
