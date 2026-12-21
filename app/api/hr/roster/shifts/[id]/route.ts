import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { cancelShift, updateShift, type RosterShiftRow } from "@/lib/hr/roster";
import { ShiftCancelQuery, ShiftUpdateSchema } from "@/lib/hr/roster-schemas";

type Params = { id: string };

/** What the Activity log keeps of a shift: its person, day and times. */
function snapshot(shift: RosterShiftRow) {
  return { employeeId: shift.employeeId, day: shift.day, startsAt: shift.startsAt, endsAt: shift.endsAt, breakMinutes: shift.breakMinutes, label: shift.label };
}

/**
 * PATCH /api/hr/roster/shifts/:id — changes a shift (§4.5,
 * `hr.manage_roster`), `version` being the one read. A published shift stays
 * published, keeps its person, must not overlap another of theirs (409 with
 * the issues), and its person hears; that change is audited.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:roster:shift", preset: "moderate" },
    idempotency: { routeId: "hr.roster.shift.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const body = await validateBody(request, ShiftUpdateSchema);
    const result = await updateShift(session.user, params.id, body);
    if (result.after.status === "published") {
      await audit(createAuditContext(request, session), {
        action: "UPDATE",
        resource: "hrShift",
        resourceId: result.after._id,
        changes: { before: snapshot(result.before), after: snapshot(result.after), summary: "Changed a published shift" },
        metadata: { locationId: result.after.locationId },
      });
    }
    return successResponse(result);
  },
);

/**
 * DELETE /api/hr/roster/shifts/:id?version= — takes a shift off the roster
 * (`hr.manage_roster`): a draft is deleted, a published shift becomes
 * cancelled (audited) and its person hears. Allowed on a demo (P38).
 */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_roster", demo: "allow", rateLimit: { action: "hr:roster:shift", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    const { version } = validateQuery(request, ShiftCancelQuery);
    const result = await cancelShift(session.user, params.id, version);
    if (result.outcome === "cancelled") {
      await audit(createAuditContext(request, session), {
        action: "STATUS_CHANGE",
        resource: "hrShift",
        resourceId: result.shift._id,
        changes: { before: { status: "published" }, after: { status: "cancelled", ...snapshot(result.shift) }, summary: "Cancelled a published shift" },
        metadata: { locationId: result.shift.locationId },
      });
    }
    return successResponse(result);
  },
);
