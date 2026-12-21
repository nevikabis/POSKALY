import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listRoleHolders } from "@/lib/access/roles";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

/**
 * GET /api/staff/roles/:id/holders — who holds the role, as their main role
 * or a branch till role (roles review 4), as far as the caller may see them.
 * `?moveTo=<roleId>` adds why moving each of them there would be refused
 * (review 7), so the delete dialog says it before anything is sent.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.manage_roles" },
  async ({ request, session, params }) => {
    const moveTo = new URL(request.url).searchParams.get("moveTo") ?? undefined;
    return successResponse(await listRoleHolders(staffActorOf(session.user), params.id, moveTo));
  },
);
