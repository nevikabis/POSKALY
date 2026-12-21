import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { leaveCalendar } from "@/lib/hr/leave-requests";
import { LeaveCalendarQuerySchema } from "@/lib/hr/leave-schemas";

/** GET /api/hr/leave/calendar?month=YYYY-MM — who is away which day of the month, at a branch or every branch the viewer sees, and the holidays. */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:calendar", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, LeaveCalendarQuerySchema);
  return successResponse(await leaveCalendar(query, accountingViewerOf(session.user)));
});
