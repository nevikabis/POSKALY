import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditStaffCreated } from "@/lib/access/audit-staff";
import { listStaff } from "@/lib/access/staff-list";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffCreateSchema, StaffListQuerySchema } from "@/lib/access/staff-schemas";
import { createStaffMember } from "@/lib/access/team-users";
import { resolveAccessEnd, setStaffAccessEnd } from "@/lib/access/staff-access";
import { sendAccountAccessEmail } from "@/lib/auth/account-access";
import { assertJoinableEmployee } from "@/lib/hr/employees";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { scopeOf } from "@/lib/access/scope";

/**
 * GET /api/staff — the staff the caller may see (a scoped manager: those
 * inside their branches), by search, status tab, role and branch, a page at
 * a time, with the count of each tab.
 */
export const GET = withApi({ auth: "user", permission: "staff.view" }, async ({ request, session }) => {
  const query = validateQuery(request, StaffListQuerySchema);
  return successResponse(await listStaff(staffActorOf(session.user), query));
});

/**
 * POST /api/staff — a new staff member: with a first password the creator
 * hands over, or invited by email to set one (F1's account-access link, sent
 * once; a failed send is retried from their staff page). Roles review 19:
 * `staff.create`; an access end date given here only narrows what the new
 * account gets, so it needs no other key.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "staff.create",
    demo: "block-mutations",
    rateLimit: { action: "staff:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, StaffCreateSchema);
    const audit = createAuditContext(request, session);
    const invite = input.access === "invite";
    // HRM §4.2 "Give a login": the HR file must be one the creator may manage, still without a login.
    if (input.employeeId) {
      await assertHrOn();
      await assertJoinableEmployee({ ...session.user, scope: scopeOf(session.user) }, input.employeeId);
    }
    // Roles review 14: a date already past is refused before the account exists.
    await resolveAccessEnd(input.accessEnds, new Date(), input.locationIds);
    const user = await createStaffMember(staffActorOf(session.user), {
      ...input,
      password: invite ? undefined : input.password,
    });
    await auditStaffCreated(audit, user, invite);
    if (input.accessEnds) await setStaffAccessEnd(staffActorOf(session.user), user.id, input.accessEnds, audit);
    const invitation = invite
      ? await sendAccountAccessEmail({
          userId: user.id,
          purpose: "invite",
          locale: input.locale,
          delivery: "once",
          auditContext: audit,
        })
      : null;
    return createdResponse({ user, invitation: invitation ? { status: invitation.status } : null });
  },
);
