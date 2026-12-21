import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditStaffPasswordSet } from "@/lib/access/audit-staff";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffPasswordSchema } from "@/lib/access/staff-schemas";
import { setStaffPassword } from "@/lib/access/team-users";

type Params = { id: string };

/**
 * POST /api/staff/:id/password — give a colleague a new password: someone
 * the caller outranks, never the Owner, never themselves. The way back in
 * without email; the password is never logged, audited or sent back. With
 * `resetTwoFactor`, their two-step verification is turned off as well, for
 * someone who lost the phone too.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.edit",
    demo: "block-mutations",
    rateLimit: { action: "staff:password", preset: "strict" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, StaffPasswordSchema);
    const { member, twoFactorReset } = await setStaffPassword(staffActorOf(session.user), params.id, input);
    await auditStaffPasswordSet(createAuditContext(request, session), member, twoFactorReset);
    return successResponse({ hasPassword: true, twoFactorEnabled: member.twoFactorEnabled && !twoFactorReset });
  },
);
