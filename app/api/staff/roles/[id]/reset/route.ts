import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { stampRoleCatalogue } from "@/lib/access/role-upgrade-notice";
import { resetRoleToPreset } from "@/lib/access/roles";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

const ResetSchema = z.object({
  /** The role's `updatedAt` as the editor loaded it: the difference it showed is the one applied (G2). */
  expectedUpdatedAt: z.iso.datetime().nullable(),
});

/**
 * POST /api/staff/roles/:id/reset — put a preset's permissions back to the
 * ones it shipped with (roles review 8). The caller must hold every key added
 * or taken away, and never edits the role they hold. Takes effect on each
 * holder's next request.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { expectedUpdatedAt } = await validateBody(request, ResetSchema);
    const { before, after } = await resetRoleToPreset(staffActorOf(session.user), params.id, expectedUpdatedAt);
    const added = after.permissions.filter((key) => !before.permissions.includes(key));
    const removed = before.permissions.filter((key) => !after.permissions.includes(key));
    if (added.length > 0 || removed.length > 0) {
      await audit(createAuditContext(request, session), {
        action: "PERMISSION_CHANGE",
        resource: "role",
        resourceId: after.id,
        resourceName: after.name,
        changes: {
          before: { permissions: before.permissions },
          after: { permissions: after.permissions },
          summary: [
            "Reset to the preset's default",
            added.length ? `granted ${added.join(", ")}` : "",
            removed.length ? `withdrew ${removed.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("; "),
        },
        metadata: { resetToDefault: true },
      });
    }
    // Roles review 3: a reset is a save, so the role is stamped with the catalogue it now matches.
    await stampRoleCatalogue(after.id);
    return successResponse({ role: after });
  },
);
