import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { getBranchRoles, setBranchRoles } from "@/lib/access/branch-roles-service";
import { staffActorOf } from "@/lib/access/staff-rules";

type Params = { id: string };

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const BranchRolesSchema = z.object({
  branchRoles: z.array(z.object({ locationId: recordId, roleId: recordId })).max(100),
});

/** GET /api/staff/:id/branch-roles — the member's till role at each branch that has its own (G6). */
export const GET = withApi<Params>(
  { auth: "user", permission: "staff.view" },
  async ({ session, params }) => successResponse({ branchRoles: await getBranchRoles(staffActorOf(session.user), params.id) }),
);

/**
 * PUT /api/staff/:id/branch-roles — replace the member's branch till roles
 * (G6 of the branch scope audit): at those branches their `pos.*` rights come
 * from the role named; an empty list clears them. Only roles whose till
 * rights the caller holds, at branches both work at.
 */
export const PUT = withApi<Params>(
  {
    auth: "user",
    permission: "staff.edit",
    demo: "block-mutations",
    rateLimit: { action: "staff:branch-roles", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { branchRoles } = await validateBody(request, BranchRolesSchema);
    const saved = await setBranchRoles(staffActorOf(session.user), params.id, branchRoles, createAuditContext(request, session));
    return successResponse({ branchRoles: saved });
  },
);
