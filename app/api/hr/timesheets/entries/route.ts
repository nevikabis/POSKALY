import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { addTimeEntry } from "@/lib/hr/timesheets";
import { TimeEntryCreateSchema } from "@/lib/hr/timesheet-schemas";

/**
 * POST /api/hr/timesheets/entries — types a time entry by hand (P16,
 * `hr.manage_attendance`): a clock in and out, the breaks and why. Refused
 * (422 `TIME_ENTRY_INVALID`, the problems as `{ kind, params }`) when the
 * times do not add up, and (409 `TIME_ENTRY_LOCKED`) on a day an approved pay
 * run paid. In the Activity log.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_attendance",
    rateLimit: { action: "hr:timesheets:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.timesheets.entries.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, TimeEntryCreateSchema);
    return successResponse({ entry: await addTimeEntry(hrActorOf(request, session), body) });
  },
);
