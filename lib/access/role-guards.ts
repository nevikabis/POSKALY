import { and, asc, count, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { decideBranchRoles } from "@/lib/access/branch-roles";
import { resolvePermissions } from "@/lib/access/permissions";
import { sameRoleSet } from "@/lib/access/multi-role";
import { canManageMember, carriesRole, decideRoleAssignment, keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { userBranchRolesSql, userExtraRoleIdsSql, userLocationIdsSql, userRegisterIdsSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { roles, userBranchRoles, userExtraRoles, users } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Team change guards — who may change whom on the Team page.
 *
 * The business has an Owner: the account (or accounts) carrying
 * `User.isOwner`, stamped by the install wizard on the first account.
 * Ownership is a designation on an account, deliberately NOT a role: the
 * Owner holds every permission whatever role they carry, and the rules below
 * do not depend on any role's permissions.
 *
 * The rules are pure functions over a loaded context so they can be pinned by
 * tests and read in one place; the DB lookups that build the context live
 * below. Three invariants:
 *
 *  1. The Owner is untouchable — no role change, no suspension, no removal,
 *     by anyone. Ownership transfer is a deliberate non-feature: it would be
 *     an account-security event, not a team edit.
 *  2. Nobody edits their own role or status — an administrator who demotes or
 *     suspends themself is locked out with no one left to undo it.
 *  3. The business keeps at least one active Owner — the owner flag cannot be
 *     taken from the last one. With rule 1 this only matters where several
 *     accounts are owners.
 */

export interface TeamChangeContext {
  actorUserId: string;
  targetUserId: string;
  /** Target holds the Owner designation (`User.isOwner`). */
  targetIsOwner: boolean;
  /** Active owners other than the target. */
  otherActiveOwnerCount: number;
}

export type TeamChangeDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

const allowed = { allowed: true } as const;

function refuse(reason: string): TeamChangeDecision {
  return { allowed: false, reason };
}

/** Changing which role the target carries (`User.roleId`). */
export function decideRoleChange(
  ctx: TeamChangeContext,
  currentRoleId: string | null,
  newRoleId: string | null,
): TeamChangeDecision {
  if (currentRoleId === newRoleId) return allowed;
  if (ctx.targetIsOwner) return refuse("The owner's role cannot be changed");
  if (ctx.actorUserId === ctx.targetUserId) {
    return refuse("You cannot change your own role");
  }
  return allowed;
}

/**
 * Roles review 20: changing the roles the target carries, main and extra
 * together: the same rules as the main role alone (never the Owner, never
 * yourself).
 */
export function decideRoleSetChange(
  ctx: TeamChangeContext,
  current: { main: string | null; extras: readonly string[] },
  next: { main: string | null; extras: readonly string[] },
): TeamChangeDecision {
  if (sameRoleSet(current, next)) return allowed;
  if (ctx.targetIsOwner) return refuse("The owner's role cannot be changed");
  if (ctx.actorUserId === ctx.targetUserId) return refuse("You cannot change your own role");
  return allowed;
}

/** Suspending or reactivating the target. */
export function decideStatusChange(
  ctx: TeamChangeContext,
  newStatus: string,
): TeamChangeDecision {
  if (ctx.targetIsOwner) return refuse("The owner's account status cannot be changed");
  if (ctx.actorUserId === ctx.targetUserId) {
    return refuse("You cannot change your own account status");
  }
  if (
    newStatus !== USER_ACCOUNT_STATUS.ACTIVE &&
    newStatus !== USER_ACCOUNT_STATUS.SUSPENDED
  ) {
    return refuse("Unknown account status");
  }
  return allowed;
}

/** Deleting the target's account. */
export function decideRemoval(ctx: TeamChangeContext): TeamChangeDecision {
  if (ctx.targetIsOwner) return refuse("The owner account cannot be removed");
  if (ctx.actorUserId === ctx.targetUserId) {
    return refuse("You cannot remove your own account");
  }
  return allowed;
}

/**
 * Giving or taking the owner designation. Taking it from the last active
 * Owner is refused: that would leave a business nobody fully controls.
 */
export function decideOwnershipChange(
  ctx: TeamChangeContext,
  makeOwner: boolean,
): TeamChangeDecision {
  if (ctx.targetIsOwner === makeOwner) return allowed;
  if (ctx.actorUserId === ctx.targetUserId) {
    return refuse("You cannot change your own ownership");
  }
  if (!makeOwner && ctx.otherActiveOwnerCount === 0) {
    return refuse("The business must keep at least one active owner");
  }
  return allowed;
}

/**
 * Deleting a role. A system preset is never deleted (its slug is how a later
 * version finds it), and a role still held by someone would leave them with
 * no permissions at all.
 */
export function decideRoleDeletion(
  role: { isSystem?: boolean },
  usersWithRole: number,
): TeamChangeDecision {
  if (role.isSystem) return refuse("A built-in role cannot be deleted");
  if (usersWithRole > 0) {
    return refuse(
      `This role is still assigned to ${usersWithRole} ${usersWithRole === 1 ? "account" : "accounts"}`,
    );
  }
  return allowed;
}

/**
 * Active owners other than the given user. Every account has a status (it
 * defaults to active), as the session read treats a missing one.
 */
async function countOtherActiveOwners(excludeUserId: string): Promise<number> {
  const [row] = await getDb()
    .select({ count: count() })
    .from(users)
    .where(and(ne(users.id, excludeUserId), eq(users.isOwner, true), eq(users.status, USER_ACCOUNT_STATUS.ACTIVE)));
  return row?.count ?? 0;
}

/** Loads the guard context for one target. Null when the target does not exist. */
export async function loadTeamChangeContext(params: {
  actorUserId: string;
  targetUserId: string;
}): Promise<TeamChangeContext | null> {
  const [target] = await getDb()
    .select({ isOwner: users.isOwner })
    .from(users)
    .where(eq(users.id, params.targetUserId))
    .limit(1);
  if (!target) return null;
  return {
    actorUserId: params.actorUserId,
    targetUserId: params.targetUserId,
    targetIsOwner: target.isOwner === true,
    otherActiveOwnerCount: await countOtherActiveOwners(params.targetUserId),
  };
}

/**
 * The guard context for deleting a role: the role and how many accounts hold
 * it, both read through `tx` when given, so the delete that follows stands on
 * the same snapshot.
 */
export async function loadRoleDeletionContext(
  roleId: string,
  tx?: Executor,
): Promise<{ role: typeof roles.$inferSelect; usersWithRole: number } | null> {
  const executor = tx ?? getDb();
  const [role] = await executor.select().from(roles).where(eq(roles._id, roleId)).limit(1);
  if (!role) return null;
  // G6: a role given as someone's till role at a branch is held too, and (roles review 20) as an extra role.
  const [holders] = await executor.select({ count: count() }).from(users).where(roleHolderFilter(roleId));
  return { role, usersWithRole: holders?.count ?? 0 };
}

/**
 * Everyone who holds a role: as their main role, as an extra role (roles
 * review 20), or as their till role at a branch (G6). One person matches once
 * whichever way they hold it; the role list counts by the same rule
 * (lib/access/roles.ts `userCounts`). A condition on `users`.
 */
export function roleHolderFilter(roleId: string): SQL {
  return or(
    eq(users.roleId, roleId),
    sql`exists (select 1 from ${userExtraRoles} where ${userExtraRoles.userId} = ${users.id} and ${userExtraRoles.roleId} = ${roleId})`,
    sql`exists (select 1 from ${userBranchRoles} where ${userBranchRoles.userId} = ${users.id} and ${userBranchRoles.roleId} = ${roleId})`,
  )!;
}

// ─── Roles review 7: moving everyone off a role, archiving it ───────────────

/** Someone who holds a role, as moving them off it reads them. */
export interface RoleHolderFacts {
  id: string;
  name: string;
  email: string;
  isOwner: boolean;
  /** What their roles grant together, main and extra, resolved (every key for the Owner). */
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
  /** The role is their main role. */
  main: boolean;
  /** Roles review 20: the role is one of their extra roles. */
  extra?: boolean;
  /** The branches where the role is their till role. */
  tillAt: readonly string[];
}

/** Why a move is refused; the screen words each code in the reader's language. */
export type RoleHandoverRefusal =
  | "built_in"
  | "no_target"
  | "same_role"
  | "target_missing"
  | "target_archived"
  | "target_beyond_actor"
  | "owner"
  | "self"
  | "out_of_reach"
  | "outranked"
  | "branch";

export const ROLE_HANDOVER_REFUSALS: Record<RoleHandoverRefusal, string> = {
  built_in: "A built-in role cannot be deleted",
  no_target: "Pick the role to move everyone to",
  same_role: "Pick a different role to move everyone to",
  target_missing: "That role does not exist",
  target_archived: "That role is archived: it cannot be given to anyone new",
  target_beyond_actor: "You can only give a role whose permissions you hold yourself",
  owner: "The owner's role cannot be changed",
  self: "You cannot change your own role",
  out_of_reach: "You cannot manage this person",
  outranked: "You can only change someone whose permissions you hold yourself",
  branch: "Their till role at a branch cannot be changed by you",
};

export interface RoleHandoverCheck {
  /** A refusal for the move as a whole (the role, the target, the actor), or null. */
  refusal: RoleHandoverRefusal | null;
  /** Per person: why they cannot be moved, or null. */
  holders: Array<{ id: string; refusal: RoleHandoverRefusal | null }>;
}

/**
 * Whether `actor` may move every holder of `role` to `target`: each move is the
 * same as giving that person the role by hand (team-users `updateStaffMember`,
 * branch-roles-service `setBranchRoles`). The actor holds every key of the
 * target role, and outranks each person; never the Owner, never themself.
 */
export function checkRoleHandover(
  actor: StaffActor,
  role: { id: string; isSystem: boolean },
  target: { id: string; permissions: readonly string[]; archived: boolean } | null | undefined,
  holders: readonly RoleHolderFacts[],
): RoleHandoverCheck {
  const refusal: RoleHandoverRefusal | null = role.isSystem
    ? "built_in"
    : target === undefined
      ? "no_target"
      : target === null
        ? "target_missing"
        : target.id === role.id
          ? "same_role"
          : target.archived
            ? "target_archived"
            : !decideRoleAssignment(actor, target.permissions).allowed
              ? "target_beyond_actor"
              : null;
  return {
    refusal,
    holders: holders.map((holder) => ({ id: holder.id, refusal: holderRefusal(actor, target ?? null, holder) })),
  };
}

function holderRefusal(
  actor: StaffActor,
  target: { permissions: readonly string[] } | null,
  holder: RoleHolderFacts,
): RoleHandoverRefusal | null {
  if (holder.isOwner) return "owner";
  if (holder.id === actor.id) return "self";
  if (!canManageMember(actor, { id: holder.id, isOwner: holder.isOwner, locationIds: holder.locationIds, registerIds: holder.registerIds })) {
    return "out_of_reach";
  }
  if (keysBeyond(actor, holder.permissions).length > 0) return "outranked";
  if (target && holder.tillAt.length > 0) {
    const branches = decideBranchRoles(
      actor,
      { id: holder.id, isOwner: holder.isOwner, locationIds: holder.locationIds },
      holder.tillAt.map((locationId) => ({ locationId, rolePermissions: target.permissions })),
    );
    if (!branches.allowed) return "branch";
  }
  return null;
}

/** The handover as one decision: the first refusal found, naming the person it is about. */
export function decideRoleHandover(
  actor: StaffActor,
  role: { id: string; isSystem: boolean },
  target: { id: string; permissions: readonly string[]; archived: boolean } | null | undefined,
  holders: readonly RoleHolderFacts[],
): { allowed: true } | { allowed: false; refusal: RoleHandoverRefusal; reason: string; holder?: { id: string; name: string } } {
  const check = checkRoleHandover(actor, role, target, holders);
  if (check.refusal) return { allowed: false, refusal: check.refusal, reason: ROLE_HANDOVER_REFUSALS[check.refusal] };
  for (const entry of check.holders) {
    if (!entry.refusal) continue;
    const holder = holders.find((row) => row.id === entry.id)!;
    const name = holder.name || holder.email;
    return {
      allowed: false,
      refusal: entry.refusal,
      reason: `${name}: ${ROLE_HANDOVER_REFUSALS[entry.refusal]}`,
      holder: { id: holder.id, name },
    };
  }
  return allowed;
}

/**
 * Archiving or restoring a role. A preset is never archived: the install,
 * the seed and every later version find it by its slug, and a business
 * always keeps its starting roles to give.
 */
export function decideRoleArchive(
  actor: Pick<StaffActor, "isOwner" | "roleId" | "roleIds">,
  role: { isSystem?: boolean; id: string },
): TeamChangeDecision {
  if (role.isSystem) return refuse("A built-in role cannot be archived");
  // Nobody edits a role they carry (staff-rules rule 2), main or extra, its standing too.
  if (!actor.isOwner && carriesRole(actor, role.id)) return refuse("You cannot change the role you hold");
  return allowed;
}

/**
 * Everyone holding the role, with what their roles grant together (main and
 * extra, roles review 20), read through `tx` when given so a move that
 * follows stands on the same snapshot.
 */
export async function loadRoleHolders(roleId: string, tx?: Executor): Promise<RoleHolderFacts[]> {
  const executor = tx ?? getDb();
  const holders = await executor
    .select({
      _id: users.id,
      name: users.name,
      email: users.email,
      isOwner: users.isOwner,
      roleId: users.roleId,
      extraRoleIds: userExtraRoleIdsSql(),
      branchRoles: userBranchRolesSql(),
      locationIds: userLocationIdsSql(),
      registerIds: userRegisterIdsSql(),
    })
    .from(users)
    .where(roleHolderFilter(roleId))
    .orderBy(asc(sql`${users.name} collate "C"`), asc(users.id));
  const heldIds = [...new Set(holders.flatMap((user) => [user.roleId, ...user.extraRoleIds]).filter((id): id is string => Boolean(id)))];
  const held = heldIds.length
    ? await executor.select({ _id: roles._id, permissions: roles.permissions }).from(roles).where(inArray(roles._id, heldIds))
    : [];
  const roleById = new Map(held.map((role) => [role._id, role]));
  return holders.map((user) => ({
    id: user._id,
    name: user.name ?? "",
    email: user.email ?? "",
    isOwner: user.isOwner === true,
    permissions: resolvePermissions({
      isOwner: user.isOwner === true,
      role: user.roleId ? (roleById.get(user.roleId) ?? null) : null,
      extraRoles: user.extraRoleIds.map((id) => roleById.get(id) ?? null),
    }),
    locationIds: user.locationIds,
    registerIds: user.registerIds,
    main: user.roleId ? user.roleId === roleId : false,
    extra: user.extraRoleIds.some((id) => id === roleId),
    tillAt: user.branchRoles.filter((entry) => entry.roleId === roleId).map((entry) => entry.locationId),
  }));
}
