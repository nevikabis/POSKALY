import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { ProfileSchema } from "@/lib/access/staff-schemas";
import { updateOwnName } from "@/lib/access/team-users";

/**
 * PATCH /api/profile — the signed-in person's own name. Every account may
 * call it (no permission: it changes only the caller). Password and 2FA have
 * their own routes; the register PIN is POST /api/pos/operator/pin.
 */
export const PATCH = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "profile:update", preset: "moderate" },
  },
  async ({ request, session }) => {
    const { name } = await validateBody(request, ProfileSchema);
    await updateOwnName(session.user.id, name);
    if (name !== session.user.name) {
      await auditUpdate(
        createAuditContext(request, session),
        "user",
        session.user.id,
        { name: session.user.name },
        { name },
        session.user.email,
      );
    }
    return successResponse({ name });
  },
);
