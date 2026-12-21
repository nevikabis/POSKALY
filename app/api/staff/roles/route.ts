import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { createRole, listRoles } from "@/lib/access/roles";
import { unmetDependencies } from "@/lib/access/permission-dependencies";
import { stampRoleCatalogue } from "@/lib/access/role-upgrade-notice";
import { staffActorOf } from "@/lib/access/staff-rules";
import { RoleCreateSchema } from "@/lib/access/staff-schemas";

/**
 * GET /api/staff/roles — every role with what it grants and how many hold
 * it: the role matrix, the staff form's role picker and the staff list's role
 * filter (roles review 19: whoever sees, adds or edits staff).
 */
export const GET = withApi(
  { auth: "user", permission: ["staff.view", "staff.create", "staff.edit", "staff.manage_roles"] },
  async () => successResponse({ roles: await listRoles() }),
);

/** POST /api/staff/roles — a custom role, empty or copied from another; only keys the caller holds. */
export const POST = withApi(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, RoleCreateSchema);
    const role = await createRole(staffActorOf(session.user), input);
    await auditCreate(
      createAuditContext(request, session),
      "role",
      role.id,
      { name: role.name, slug: role.slug, permissions: role.permissions },
      role.name,
    );
    // Roles review 3 and 6: the catalogue it was made against; keys that do nothing as copied.
    await stampRoleCatalogue(role.id);
    return createdResponse({ role, warnings: unmetDependencies(role.permissions) });
  },
);
