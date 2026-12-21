import { withApi } from "@/lib/api/handler";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { staffActorOf } from "@/lib/access/staff-rules";
import { StaffInviteQuerySchema } from "@/lib/access/staff-schemas";
import { requireStaffMember } from "@/lib/access/team-users";
import { recentAccountAccessEmails, sendAccountAccessEmail } from "@/lib/auth/account-access";

type Params = { id: string };

/**
 * POST /api/staff/:id/invite — email the member a link to set their password:
 * an invitation while they have none, a reset once they do (F1's account
 * access core decides, words and audits it). Not twice within 15 minutes:
 * a second email would only replace the first link. Roles review 19:
 * whoever adds staff (the invitation) or edits them (a reset link).
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: ["staff.create", "staff.edit"],
    demo: "block-mutations",
    rateLimit: { action: "staff:invite", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { locale } = validateQuery(request, StaffInviteQuerySchema);
    const member = await requireStaffMember(staffActorOf(session.user), params.id);
    if ((await recentAccountAccessEmails([member.email])).has(member.email)) {
      throw new ConflictError("An email went to this person a few minutes ago. Ask them to check their inbox.");
    }
    const result = await sendAccountAccessEmail({
      userId: member.id,
      purpose: "auto",
      locale,
      delivery: "once",
      auditContext: createAuditContext(request, session),
    });
    switch (result.status) {
      case "sent":
        return successResponse({ status: "sent", purpose: result.purpose, email: result.email });
      case "unconfigured":
        throw new ValidationError("Email is not set up yet. Set it up in Settings → Email first.");
      case "refused":
        throw new ValidationError(
          result.reason === "suspended"
            ? "A suspended account gets no sign-in link. Reactivate it first."
            : "This account has no email address to send to.",
        );
      default:
        throw new ValidationError(result.error || "The email could not be sent. Check Settings → Email.");
    }
  },
);
