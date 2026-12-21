import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { confirmTimeEntries } from "@/lib/hr/timesheets";
import { ConfirmEntriesSchema } from "@/lib/hr/timesheet-schemas";

/**
 * POST /api/hr/timesheets/confirm — a manager confirms time entries taken
 * offline (P11, `hr.manage_attendance`), one or many; each is in the
 * Activity log. Ids not to confirm are passed over and counted.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_attendance",
    rateLimit: { action: "hr:timesheets:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.timesheets.confirm" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ConfirmEntriesSchema);
    return successResponse(await confirmTimeEntries(hrActorOf(request, session), body.entryIds));
  },
);
