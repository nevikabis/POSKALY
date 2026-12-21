import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { setRoleArchived } from "@/lib/access/roles";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

const ArchiveSchema = z.object({
  archived: z.boolean(),
  /** The role's `updatedAt` as the editor loaded it (G2). */
  expectedUpdatedAt: z.iso.datetime().nullable().optional(),
});

/**
 * POST /api/staff/roles/:id/archive — archive a custom role, or restore it
 * (roles review 7). An archived role is given to nobody new; whoever holds it
 * keeps it. Never a preset, never the caller's own role.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { archived, expectedUpdatedAt } = await validateBody(request, ArchiveSchema);
    const { before, after } = await setRoleArchived(staffActorOf(session.user), params.id, archived, expectedUpdatedAt);
    if (before.archived !== after.archived) {
      await audit(createAuditContext(request, session), {
        action: "STATUS_CHANGE",
        resource: "role",
        resourceId: after.id,
        resourceName: after.name,
        changes: {
          before: { archived: before.archived },
          after: { archived: after.archived },
          fields: ["archived"],
          summary: after.archived
            ? `Archived role ${after.name}: nobody new can be given it; ${after.users} keep it`
            : `Restored role ${after.name}: it can be given again`,
        },
      });
    }
    return successResponse({ role: after });
  },
);
