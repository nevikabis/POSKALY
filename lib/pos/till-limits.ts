import "server-only";

import { eq, inArray } from "drizzle-orm";
import { effectiveTillLimits, normalizeRoleLimits, type RoleLimits, type TillLimits, type TillSeat } from "@/lib/access/role-limits";
import { combinedTillLimits } from "@/lib/access/multi-role";
import { userBranchRolesSql, userExtraRoleIdsSql } from "@/lib/access/user-records";
import { storedId } from "@/lib/catalog/db-helpers";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { roles, users } from "@/lib/pg/schema";
import type { PosOperator } from "@/lib/pos/operator";

/**
 * Roles review 11: whose limits someone works under at a till, read from
 * their roles (rules in lib/access/role-limits.ts; a role's `limits` is its
 * JSONB column). Its own module so the services that check limits are
 * tested with it stubbed.
 */

type UserRoleRow = {
  isOwner: boolean;
  roleId: string | null;
  extraRoleIds?: string[];
  branchRoles?: Array<{ locationId: string; roleId: string }>;
};

/** The account's owner flag, main role, extra roles and till role per branch, in one read; null when there is none. */
async function userRoles(userId: string): Promise<UserRoleRow | null> {
  const [user] = await getDb()
    .select({
      isOwner: users.isOwner,
      roleId: users.roleId,
      extraRoleIds: userExtraRoleIdsSql(),
      branchRoles: userBranchRolesSql(),
    })
    .from(users)
    .where(eq(users.id, storedId(userId)))
    .limit(1);
  return user ?? null;
}

/**
 * The limits of the role someone works under at a branch: their till role
 * there (G6) when they have one, else their main role. Null for the Owner,
 * an unknown account, or a role with none set.
 */
export async function roleLimitsAt(userId: string, locationId: string | null | undefined): Promise<RoleLimits | null> {
  if (!isValidId(userId)) return null;
  const user = await userRoles(userId);
  if (!user || user.isOwner) return null;
  const tillRole = locationId ? user.branchRoles?.find((entry) => String(entry.locationId) === String(locationId)) : undefined;
  const roleId = tillRole?.roleId ?? user.roleId;
  if (!roleId) return null;
  const [role] = await getDb().select({ limits: roles.limits }).from(roles).where(eq(roles._id, String(roleId))).limit(1);
  return role?.limits ? normalizeRoleLimits(role.limits) : null;
}

/**
 * The roles whose limits someone works under at a branch: their till role
 * there (G6) alone when they have one; else their main role and every extra
 * role (roles review 20), the main one first. Empty for the Owner or an
 * unknown account.
 */
async function limitRolesAt(
  userId: string,
  locationId: string | null | undefined,
): Promise<Array<{ permissions: string[]; limits?: unknown }>> {
  if (!isValidId(userId)) return [];
  const user = await userRoles(userId);
  if (!user || user.isOwner) return [];
  const tillRole = locationId ? user.branchRoles?.find((entry) => String(entry.locationId) === String(locationId)) : undefined;
  const ids = (tillRole ? [tillRole.roleId] : [user.roleId, ...(user.extraRoleIds ?? [])]).filter(Boolean).map(String);
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ _id: roles._id, permissions: roles.permissions, limits: roles.limits })
    .from(roles)
    .where(inArray(roles._id, [...new Set(ids)]));
  const byId = new Map(rows.map((role) => [role._id, role]));
  return ids.flatMap((id) => {
    const role = byId.get(id);
    // A role with no limits set reads as Mongo's absent field.
    return role ? [{ permissions: role.permissions ?? [], limits: role.limits ?? undefined }] : [];
  });
}

/**
 * Someone's limits at a branch's till, the business defaults filled in. With
 * several roles (roles review 20), per limit the most generous of the roles
 * holding its key (lib/access/multi-role.ts `combinedTillLimits`).
 */
export async function tillLimitsAt(
  person: Pick<PosOperator, "id" | "isOwner">,
  locationId: string | null | undefined,
  defaults: { discountCapPercent: number },
): Promise<TillLimits> {
  if (person.isOwner) return effectiveTillLimits(null, defaults);
  return combinedTillLimits(await limitRolesAt(person.id, locationId), defaults);
}

/** The operator as a seat at a branch: their (already branch-narrowed) keys and their limits there. */
export async function tillSeatAt(
  operator: Pick<PosOperator, "id" | "isOwner" | "permissions">,
  locationId: string | null | undefined,
  defaults: { discountCapPercent: number },
): Promise<TillSeat> {
  return { isOwner: operator.isOwner, permissions: operator.permissions, limits: await tillLimitsAt(operator, locationId, defaults) };
}
