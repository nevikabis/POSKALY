import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { deleteTimeEntry, updateTimeEntry } from "@/lib/hr/timesheets";
import { TimeEntryDeleteQuery, TimeEntryUpdateSchema } from "@/lib/hr/timesheet-schemas";

type Params = { id: string };

/**
 * PATCH /api/hr/timesheets/entries/:id — changes a time entry by hand (P16,
 * `hr.manage_attendance`), `version` being the one read, with a reason: its
 * times, breaks or branch; a missing clock out is fixed by giving one. Takes
 * its approval off. An entry in an approved pay run is 409 `TIME_ENTRY_LOCKED`.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_attendance",
    rateLimit: { action: "hr:timesheets:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.timesheets.entries.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const body = await validateBody(request, TimeEntryUpdateSchema);
    return successResponse({ entry: await updateTimeEntry(hrActorOf(request, session), params.id, body) });
  },
);

/**
 * DELETE /api/hr/timesheets/entries/:id?version=&reason= — takes a time entry
 * out (`hr.manage_attendance`), saying why; the Activity log keeps its times.
 * Allowed on a demo (P38: attendance is `allow`).
 */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_attendance", rateLimit: { action: "hr:timesheets:write", preset: "moderate" }, demo: "allow" },
  async ({ request, session, params }) => {
    await assertHrOn();
    const query = validateQuery(request, TimeEntryDeleteQuery);
    await deleteTimeEntry(hrActorOf(request, session), params.id, query);
    return successResponse({ deleted: true });
  },
);
