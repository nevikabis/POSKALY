import "server-only";

import { eq, sql, type SQL } from "drizzle-orm";
import { authAccounts, roles, userBranchRoles, userExtraRoles, userLocations, userRegisters, users } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * A staff account's lists, which MongoDB kept inside the user document and
 * PostgreSQL keeps in child tables (lib/pg/schema/identity.ts): its branches
 * (`user_locations`), tills (`user_registers`), extra roles
 * (`user_extra_roles`) and till role per branch (`user_branch_roles`). No
 * rows is what an empty or absent list was. `position` keeps each list in
 * the order it was saved.
 *
 * The readers are SQL columns for a `select` on `users`, so a list comes back
 * with its account in one round trip; the writers replace a whole list, as
 * `$set` on the array did, inside the caller's transaction when given one.
 */

/** `user.locationIds`: the branches, in the order saved. */
export function userLocationIdsSql(): SQL<string[]> {
  return sql<string[]>`coalesce((select array_agg(${userLocations.locationId} order by ${userLocations.position})::text[] from ${userLocations} where ${userLocations.userId} = ${users.id}), '{}'::text[])`;
}

/** `user.registerIds`: the tills, in the order saved. */
export function userRegisterIdsSql(): SQL<string[]> {
  return sql<string[]>`coalesce((select array_agg(${userRegisters.registerId} order by ${userRegisters.position})::text[] from ${userRegisters} where ${userRegisters.userId} = ${users.id}), '{}'::text[])`;
}

/** `user.extraRoleIds`: the roles carried beside the main one, in the order saved. */
export function userExtraRoleIdsSql(): SQL<string[]> {
  return sql<string[]>`coalesce((select array_agg(${userExtraRoles.roleId} order by ${userExtraRoles.position})::text[] from ${userExtraRoles} where ${userExtraRoles.userId} = ${users.id}), '{}'::text[])`;
}

/** `user.branchRoles`: the till role at each branch that has its own, in the order saved. */
export function userBranchRolesSql(): SQL<Array<{ locationId: string; roleId: string }>> {
  return sql<Array<{ locationId: string; roleId: string }>>`coalesce((select json_agg(json_build_object('locationId', ${userBranchRoles.locationId}, 'roleId', ${userBranchRoles.roleId}) order by ${userBranchRoles.position}) from ${userBranchRoles} where ${userBranchRoles.userId} = ${users.id}), '[]'::json)`;
}

/** The role fields a read may carry along with a role: `RoleFields` keys → their columns. */
const ROLE_FIELDS = {
  _id: roles._id,
  name: roles.name,
  slug: roles.slug,
  permissions: roles.permissions,
  homePage: roles.homePage,
  dashboardFocus: roles.dashboardFocus,
  signInHours: roles.signInHours,
  requireTwoFactor: roles.requireTwoFactor,
  // HRM P36: sign-in bound to the roster.
  signInByRoster: roles.signInByRoster,
  signInRosterMarginMinutes: roles.signInRosterMarginMinutes,
  archivedAt: roles.archivedAt,
} as const;

export type RoleField = keyof typeof ROLE_FIELDS;

function roleObject(fields: readonly RoleField[]): SQL {
  // The keys are this file's own names, written in as text (a bound key's
  // type is unknown to `json_build_object`).
  return sql`json_build_object(${sql.join(
    fields.map((field) => sql`${sql.raw(`'${field}'`)}, ${ROLE_FIELDS[field]}`),
    sql`, `,
  )})`;
}

/**
 * The account's main role as JSON (`{ _id, name, … }`), or null: what the
 * `$lookup` on `roleId` gave.
 */
export function userRoleSql<T>(fields: readonly RoleField[]): SQL<T | null> {
  return sql<T | null>`(select ${roleObject(fields)} from ${roles} where ${roles._id} = ${users.roleId})`;
}

/**
 * The account's extra roles as a JSON list, in the order MongoDB's `$lookup`
 * returned them (by id); a role gone since drops out.
 */
export function userExtraRolesSql<T>(fields: readonly RoleField[]): SQL<T[]> {
  return sql<T[]>`coalesce((select json_agg(${roleObject(fields)} order by ${roles._id} collate "C") from ${userExtraRoles} join ${roles} on ${roles._id} = ${userExtraRoles.roleId} where ${userExtraRoles.userId} = ${users.id}), '[]'::json)`;
}

/** Whether the account has a password (a credential account holding one). */
export function userHasPasswordSql(): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${authAccounts} where ${authAccounts.userId} = ${users.id} and ${authAccounts.providerId} = 'credential' and ${authAccounts.password} is not null)`;
}

/** The register PIN's `posPin` sub-document from its columns, or undefined without one (`select: false` there: ask for it by name). */
export function posPinOf(row: {
  posPinHash: string | null;
  posPinSalt: string | null;
  posPinSetAt: Date | null;
  posPinFailedAttempts: number | null;
  posPinLockedUntil: Date | null;
}): { hash: string; salt: string; setAt: Date; failedAttempts: number; lockedUntil: Date | null } | undefined {
  if (!row.posPinHash || !row.posPinSalt || !row.posPinSetAt) return undefined;
  return {
    hash: row.posPinHash,
    salt: row.posPinSalt,
    setAt: row.posPinSetAt,
    failedAttempts: row.posPinFailedAttempts ?? 0,
    lockedUntil: row.posPinLockedUntil,
  };
}

/** `signInExtension` from its columns, or null without one. */
export function signInExtensionOf(row: {
  signInExtensionUntil: Date | null;
  signInExtensionGrantedById: string | null;
  signInExtensionGrantedByName: string | null;
  signInExtensionGrantedAt: Date | null;
}): { until: Date; grantedById: string; grantedByName: string; grantedAt: Date } | null {
  if (!row.signInExtensionUntil || !row.signInExtensionGrantedAt) return null;
  return {
    until: row.signInExtensionUntil,
    grantedById: row.signInExtensionGrantedById ?? "",
    grantedByName: row.signInExtensionGrantedByName ?? "",
    grantedAt: row.signInExtensionGrantedAt,
  };
}

// ── Writing a list ───────────────────────────────────────────────────────────

/** Replaces the account's branches with `ids`, in that order (each once). */
export async function setUserLocations(executor: Executor, userId: string, ids: readonly string[]): Promise<void> {
  await executor.delete(userLocations).where(eq(userLocations.userId, userId));
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    await executor.insert(userLocations).values(unique.map((locationId, position) => ({ userId, locationId, position })));
  }
}

/** Replaces the account's tills with `ids`, in that order (each once). */
export async function setUserRegisters(executor: Executor, userId: string, ids: readonly string[]): Promise<void> {
  await executor.delete(userRegisters).where(eq(userRegisters.userId, userId));
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    await executor.insert(userRegisters).values(unique.map((registerId, position) => ({ userId, registerId, position })));
  }
}

/** Replaces the account's extra roles with `ids`, in that order (each once); [] takes them all off. */
export async function setUserExtraRoles(executor: Executor, userId: string, ids: readonly string[]): Promise<void> {
  await executor.delete(userExtraRoles).where(eq(userExtraRoles.userId, userId));
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    await executor.insert(userExtraRoles).values(unique.map((roleId, position) => ({ userId, roleId, position })));
  }
}

/** Replaces the account's till role per branch; [] clears them. */
export async function setUserBranchRoles(
  executor: Executor,
  userId: string,
  entries: ReadonlyArray<{ locationId: string; roleId: string }>,
): Promise<void> {
  await executor.delete(userBranchRoles).where(eq(userBranchRoles.userId, userId));
  if (entries.length > 0) {
    await executor
      .insert(userBranchRoles)
      .values(entries.map((entry, position) => ({ userId, locationId: entry.locationId, roleId: entry.roleId, position })));
  }
}
