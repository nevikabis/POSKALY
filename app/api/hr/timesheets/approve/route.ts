import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { approveTimesheets } from "@/lib/hr/timesheets";
import { ApproveTimesheetsSchema } from "@/lib/hr/timesheet-schemas";

/**
 * POST /api/hr/timesheets/approve — approves a period's hours (P16,
 * `hr.manage_attendance`), for the people named or everyone the viewer may
 * see: its closed, confirmed entries. Answers what was left and why, as
 * `{ kind, params }`. One Activity log row a person.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_attendance",
    rateLimit: { action: "hr:timesheets:approve", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.timesheets.approve" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ApproveTimesheetsSchema);
    return successResponse(await approveTimesheets(hrActorOf(request, session), body));
  },
);
