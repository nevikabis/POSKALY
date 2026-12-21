import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditStaffRemoved, auditStaffUpdated } from "@/lib/access/audit-staff";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffUpdateSchema } from "@/lib/access/staff-schemas";
import { getStaffMember, removeStaffMember, updateStaffMember } from "@/lib/access/team-users";

type Params = { id: string };

/** GET /api/staff/:id — one staff member, with their notes and PIN state (never the PIN). */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.view" },
  async ({ session, params }) => successResponse({ user: await getStaffMember(staffActorOf(session.user), params.id) }),
);

/**
 * PATCH /api/staff/:id — name, job title, roles, status, branches, registers.
 * Every change passes F1's Owner guards and the staff rules; a suspension
 * ends the member's sessions at once. Roles review 19: the status takes
 * `staff.suspend`, every other field `staff.edit` (team-users decides per field).
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: ["staff.edit", "staff.suspend"],
    demo: "block-mutations",
    rateLimit: { action: "staff:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, StaffUpdateSchema);
    const { before, after } = await updateStaffMember(staffActorOf(session.user), params.id, input);
    await auditStaffUpdated(createAuditContext(request, session), before, after);
    return successResponse({ user: after });
  },
);

/** DELETE /api/staff/:id — remove an account; never the Owner, never yourself. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "staff.delete",
    demo: "block-mutations",
    rateLimit: { action: "staff:remove", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const removed = await removeStaffMember(staffActorOf(session.user), params.id);
    await auditStaffRemoved(createAuditContext(request, session), removed);
    return successResponse({ removed: true });
  },
);
