import "server-only";
import { isValidId } from "@/lib/ids";

import { eq, inArray } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { decideBranchRoles } from "@/lib/access/branch-roles";
import { claimRoleForAssignment } from "@/lib/access/roles";
import { keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { getStaffMember } from "@/lib/access/team-users";
import { setUserBranchRoles, userBranchRolesSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { locations, roles, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * G6 (branch scope audit): a staff member's till role per branch, read and
 * written from their staff page (`user_branch_roles`, rule in
 * lib/access/branch-roles.ts). The POS applies it at the register
 * (lib/pos/operator.ts `assertOperatorAt`).
 */

export interface BranchRoleRow {
  locationId: string;
  roleId: string;
}

/** The member's branch till roles, for someone who may see them. */
export async function getBranchRoles(actor: StaffActor, memberId: string): Promise<BranchRoleRow[]> {
  await getStaffMember(actor, memberId);
  const [user] = await getDb()
    .select({ branchRoles: userBranchRolesSql() })
    .from(users)
    .where(eq(users.id, memberId))
    .limit(1);
  return (user?.branchRoles ?? []).map((entry) => ({ locationId: String(entry.locationId), roleId: String(entry.roleId) }));
}

/**
 * Replaces the member's branch till roles (an empty list clears them). The
 * actor must outrank the member, as for any change to them, and hold the till
 * rights of every role given; each role is claimed in the same transaction
 * so one deleted meanwhile is refused, never left on the account.
 */
export async function setBranchRoles(
  actor: StaffActor,
  memberId: string,
  entries: BranchRoleRow[],
  context: AuditContext,
): Promise<BranchRoleRow[]> {
  const member = await getStaffMember(actor, memberId);
  if (!member.isOwner && keysBeyond(actor, member.permissions).length > 0) {
    throw new AuthorizationError("You can only change someone whose permissions you hold yourself");
  }
  const roleIds = [...new Set(entries.map((entry) => entry.roleId))].filter((id) => isValidId(id));
  const locationIds = [...new Set(entries.map((entry) => entry.locationId))].filter((id) => isValidId(id));
  const [givenRoles, branches, current] = await Promise.all([
    roleIds.length
      ? getDb()
          .select({ _id: roles._id, permissions: roles.permissions, name: roles.name, archivedAt: roles.archivedAt })
          .from(roles)
          .where(inArray(roles._id, roleIds))
      : [],
    locationIds.length
      ? getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, locationIds))
      : [],
    getBranchRoles(actor, memberId),
  ]);
  const roleById = new Map(givenRoles.map((role) => [role._id, role]));
  const branchById = new Map(branches.map((branch) => [branch._id, branch]));
  for (const entry of entries) {
    const role = roleById.get(entry.roleId);
    if (!role) throw new ValidationError("That role does not exist");
    if (!branchById.has(entry.locationId)) throw new ValidationError("That branch does not exist");
    // Roles review 7: an archived role stays where it is held, and is given nowhere new.
    if (role.archivedAt && !current.some((row) => row.locationId === entry.locationId && row.roleId === entry.roleId)) {
      throw new ValidationError("That role is archived: it cannot be given to anyone new");
    }
  }
  const decision = decideBranchRoles(
    actor,
    { id: member.id, isOwner: member.isOwner, locationIds: member.locationIds },
    entries.map((entry) => ({ locationId: entry.locationId, rolePermissions: roleById.get(entry.roleId)?.permissions ?? [] })),
  );
  if (!decision.allowed) throw new ValidationError(decision.reason);

  await withTransaction("staff.branch-roles", async (tx) => {
    for (const roleId of roleIds) await claimRoleForAssignment(roleId, tx);
    await setUserBranchRoles(tx, member.id, entries);
    // The account was written: its `updatedAt` moves, as the document's did.
    await tx.update(users).set({ updatedAt: new Date() }).where(eq(users.id, member.id));
  });

  await audit(context, {
    action: "UPDATE",
    resource: "user",
    resourceId: member.id,
    resourceName: member.email,
    changes: {
      fields: ["branchRoles"],
      summary:
        entries.length > 0
          ? `Till roles of ${member.email}: ${entries.map((entry) => `${branchById.get(entry.locationId)?.name ?? entry.locationId} → ${roleById.get(entry.roleId)?.name ?? entry.roleId}`).join(", ")}`
          : `Cleared the branch till roles of ${member.email}`,
    },
  });
  return entries;
}
