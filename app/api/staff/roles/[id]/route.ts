import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, auditDelete, auditRoleChange, auditUpdate, createAuditContext } from "@/lib/audit";
import { auditRolePermissions } from "@/lib/access/audit-staff";
import { unmetDependencies } from "@/lib/access/permission-dependencies";
import { stampRoleCatalogue } from "@/lib/access/role-upgrade-notice";
import { deleteRole, deleteRoleMovingHolders, updateRole } from "@/lib/access/roles";
import { staffActorOf } from "@/lib/access/staff-rules";
import { RoleUpdateSchema } from "@/lib/access/staff-schemas";

type Params = { id: string };

/**
 * PATCH /api/staff/roles/:id — rename, describe or re-permission a role (a
 * preset too; its slug never changes), or pick where its holders land after
 * signing in and the job their dashboard is laid out for. Nobody grants a key
 * they lack, or edits the role they hold. Takes effect on each holder's next
 * request.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validateBody(request, RoleUpdateSchema);
    const { before, after } = await updateRole(staffActorOf(session.user), params.id, input);
    const audit = createAuditContext(request, session);
    await auditRolePermissions(audit, after, before.permissions, after.permissions);
    if (
      before.name !== after.name ||
      before.description !== after.description ||
      before.homePage !== after.homePage ||
      before.dashboardFocus !== after.dashboardFocus
    ) {
      await auditUpdate(
        audit,
        "role",
        after.id,
        { name: before.name, description: before.description, homePage: before.homePage, dashboardFocus: before.dashboardFocus },
        { name: after.name, description: after.description, homePage: after.homePage, dashboardFocus: after.dashboardFocus },
        after.name,
      );
    }
    // Roles review 3 and 6: the catalogue it was saved against; keys that do nothing as saved (a warning, not a refusal).
    await stampRoleCatalogue(after.id);
    return successResponse({ role: after, warnings: unmetDependencies(after.permissions) });
  },
);

/**
 * DELETE /api/staff/roles/:id — a custom role nobody holds; never a preset.
 * `?moveTo=<roleId>` (roles review 7) first moves everyone holding it, main
 * and till role alike, to that role in the same transaction; each move obeys
 * the rules of giving the role by hand, and one refused leaves everything as
 * it was (409 ROLE_MOVE_REFUSED). Each move is written to the Activity log.
 */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "staff.manage_roles",
    demo: "block-mutations",
    rateLimit: { action: "roles:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const actor = staffActorOf(session.user);
    const moveTo = new URL(request.url).searchParams.get("moveTo");
    const context = createAuditContext(request, session);
    if (!moveTo) {
      const role = await deleteRole(actor, params.id);
      await auditDelete(context, "role", role.id, { name: role.name, slug: role.slug, permissions: role.permissions }, role.name);
      return successResponse({ removed: true, moved: 0 });
    }
    const { role, target, moved } = await deleteRoleMovingHolders(actor, params.id, moveTo);
    for (const person of moved) {
      if (person.main) await auditRoleChange(context, person.id, role.slug, target.slug, person.email);
      // Roles review 20: an extra role moved (or dropped, when they already carried the target).
      if (person.extra) {
        await audit(context, {
          action: "ROLE_CHANGE",
          resource: "user",
          resourceId: person.id,
          resourceName: person.email,
          changes: {
            before: { extraRoles: [role.slug] },
            after: { extraRoles: [target.slug] },
            fields: ["extraRoles"],
            summary: `Extra role of ${person.email}: ${role.name} → ${target.name} (${role.name} deleted)`,
          },
        });
      }
      if (person.tillAt.length > 0) {
        await audit(context, {
          action: "UPDATE",
          resource: "user",
          resourceId: person.id,
          resourceName: person.email,
          changes: {
            fields: ["branchRoles"],
            summary: `Till role of ${person.email} at ${person.tillAt.map((branch) => branch.name).join(", ")}: ${role.name} → ${target.name} (${role.name} deleted)`,
          },
        });
      }
    }
    await audit(context, {
      action: "DELETE",
      resource: "role",
      resourceId: role.id,
      resourceName: role.name,
      changes: {
        before: { name: role.name, slug: role.slug, permissions: role.permissions },
        summary: `Deleted role: ${role.name}; moved ${moved.length} ${moved.length === 1 ? "person" : "people"} to ${target.name}`,
      },
      metadata: { movedTo: target.id, moved: moved.map((person) => person.id) },
    });
    return successResponse({ removed: true, moved: moved.length });
  },
);
