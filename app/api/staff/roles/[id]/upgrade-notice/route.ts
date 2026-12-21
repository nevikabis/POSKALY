import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { dismissRoleUpgradeNotice } from "@/lib/access/role-upgrade-notice";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

const DismissSchema = z.object({
  /** The keys the notice showed: only those are dismissed, so a newer one still shows. */
  keys: z.array(z.string().max(80)).min(1).max(500),
});

/**
 * POST /api/staff/roles/:id/upgrade-notice — dismiss a role's "new
 * permissions" notice (roles review 3) for the keys it showed. Nothing is
 * granted or taken away; the role's version does not move. Only someone who
 * works at every branch, and never on the role they hold.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { keys } = await validateBody(request, DismissSchema);
    const result = await dismissRoleUpgradeNotice(staffActorOf(session.user), params.id, keys);
    if (result.dismissed.length > 0) {
      await audit(createAuditContext(request, session), {
        action: "UPDATE",
        resource: "role",
        resourceId: result.id,
        resourceName: result.name,
        changes: {
          fields: [result.isSystem ? "dismissedPresetKeys" : "catalogueKeys"],
          summary: result.isSystem
            ? `Chose not to add the new preset permissions ${result.dismissed.join(", ")}`
            : `Noted the new permissions ${result.dismissed.join(", ")}`,
        },
        metadata: { upgradeNoticeDismissed: result.dismissed },
      });
    }
    return successResponse({ dismissed: result.dismissed });
  },
);
