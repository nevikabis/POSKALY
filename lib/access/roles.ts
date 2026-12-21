import "server-only";
import { isValidId, newId } from "@/lib/ids";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { expandPermissionKeys } from "@/config/permissions.config";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { ROLE_HOME_PAGES, roleHomePageOf, type RoleHomePage } from "@/lib/access/home-page";
import { DASHBOARD_FOCUSES, roleDashboardFocusOf, type RoleDashboardFocus } from "@/lib/dashboard/widgets";
import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { byBytes, duplicateKeyError, sameInstant } from "@/lib/access/pg-helpers";
import {
  checkRoleHandover,
  decideRoleArchive,
  decideRoleDeletion,
  decideRoleHandover,
  loadRoleDeletionContext,
  loadRoleHolders,
  type RoleHandoverRefusal,
} from "@/lib/access/role-guards";
import { presetOfRole } from "@/lib/access/role-presets";
import { canManageMember, decideRolePermissionsEdit, decideRoleWrite, type StaffActor } from "@/lib/access/staff-rules";
import { getDb } from "@/lib/pg/client";
import { hasFeature } from "@/lib/business-type";
import { auditLogs, locations, roles, userBranchRoles, userExtraRoles, users } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";

/**
 * Roles: the one writer of the `roles` table (Staff → Roles, the role
 * matrix). The system presets may be renamed and re-permissioned but never
 * deleted, and their slug never changes (a later version finds "cashier" by
 * it); custom roles are the owner's own. Nobody grants or takes away a key they
 * do not hold, nobody edits the role they carry, and only someone who works at
 * every branch writes a role at all (lib/access/staff-rules.ts).
 */

export interface RoleRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
  /** Known keys only, in catalogue order. */
  permissions: string[];
  users: number;
  /** Where its holders land after signing in (cashier dashboard audit G10). */
  homePage: RoleHomePage;
  /** Which job its holders' dashboard is laid out for; "auto" picks one from the keys (role dashboards R1). */
  dashboardFocus: RoleDashboardFocus;
  /** When the role was last written: the editor sends it back with a save (G2). */
  updatedAt: string | null;
  /** Roles review 7: given to nobody new; its holders keep it. */
  archived: boolean;
}

type RoleRecord = typeof roles.$inferSelect;

/** What the role schema did to a value on its way in (models/role.model.ts). */
const ROLE_RULES: Record<string, FieldRule> = {
  name: { required: "Name is required", trim: true, maxlength: [80, "Name cannot exceed 80 characters"] },
  slug: {
    required: true,
    trim: true,
    lowercase: true,
    match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase letters, digits and hyphens"],
  },
  description: { trim: true, maxlength: 500 },
  homePage: { enum: ROLE_HOME_PAGES },
  dashboardFocus: { enum: DASHBOARD_FOCUSES },
};

const versionOf = (role: Pick<RoleRecord, "updatedAt">): string | null =>
  role.updatedAt ? new Date(role.updatedAt).toISOString() : null;

/** 409 ROLE_CHANGED: someone saved the role after this editor loaded it. */
function roleChanged(): ApiError {
  return new ApiError(
    "Someone else saved this role while you were editing it. Reload it and make your change again.",
    409,
    "ROLE_CHANGED",
  );
}

/**
 * Known keys, each once, in the catalogue's order; a retired key reads as the
 * keys that replaced it (roles review 19), so a role saved before its
 * migration keeps what it granted.
 */
export function normalizePermissionList(keys: readonly unknown[]): string[] {
  return expandPermissionKeys(keys);
}

function toRow(role: RoleRecord, users: number): RoleRow {
  return {
    id: role._id,
    name: role.name,
    slug: role.slug,
    description: role.description ?? "",
    isSystem: role.isSystem === true,
    permissions: normalizePermissionList(role.permissions ?? []),
    users,
    homePage: roleHomePageOf(role.homePage),
    dashboardFocus: roleDashboardFocusOf(role.dashboardFocus),
    updatedAt: versionOf(role),
    archived: Boolean(role.archivedAt),
  };
}

/**
 * How many people hold each role: as their main role, an extra role (roles
 * review 20) or a branch till role (G6), one person once per role however
 * they hold it. The same rule as the delete's count (role-guards
 * `roleHolderFilter`), so the list never offers Delete on a role someone
 * still holds (roles review 1).
 */
async function userCounts(executor: Executor = getDb()): Promise<Map<string, number>> {
  const result = await executor.execute<{ role_id: string; count: number }>(sql`
    select held.role_id, count(*)::int as count
    from (
      select ${users.id} as user_id, ${users.roleId} as role_id from ${users} where ${users.roleId} is not null
      union
      select ${userExtraRoles.userId}, ${userExtraRoles.roleId} from ${userExtraRoles}
      union
      select ${userBranchRoles.userId}, ${userBranchRoles.roleId} from ${userBranchRoles}
    ) as held
    group by held.role_id
  `);
  return new Map(result.rows.map((row) => [row.role_id, Number(row.count)]));
}

/**
 * Hotel T5 (QA §6): the restaurant's built-in roles (migration 20261128084253 made them in every shop). 2026-12-12: the delivery
 * Rider too (its one key is `restaurant.deliver`), which a wholesale shop's Roles page showed.
 */
const RESTAURANT_SYSTEM_ROLES = new Set(["waiter", "kitchen", "rider"]);

/**
 * Every role, the presets first, with how many accounts hold each. A shop without the restaurant feature does not see the
 * built-in Waiter and Kitchen (the Roles page and every role picker read this list), unless someone holds one; the rows stay.
 */
export async function listRoles(): Promise<RoleRow[]> {
  const [rows, counts, restaurant] = await Promise.all([
    getDb().select().from(roles).orderBy(desc(roles.isSystem), asc(byBytes(roles.name))),
    userCounts(),
    hasFeature("restaurant"),
  ]);
  return rows
    .filter((role) => restaurant || !role.isSystem || !RESTAURANT_SYSTEM_ROLES.has(role.slug) || (counts.get(role._id) ?? 0) > 0)
    .map((role) => toRow(role, counts.get(role._id) ?? 0));
}

async function findRole(id: string, executor: Executor = getDb()): Promise<RoleRecord | null> {
  if (!isValidId(id)) return null;
  const [role] = await executor.select().from(roles).where(eq(roles._id, id)).limit(1);
  return role ?? null;
}

async function requireRole(id: string): Promise<RoleRecord> {
  const role = await findRole(id);
  if (!role) throw new NotFoundError("Role not found");
  return role;
}

async function slugTaken(slug: string): Promise<boolean> {
  const [row] = await getDb().select({ _id: roles._id }).from(roles).where(eq(roles.slug, slug)).limit(1);
  return Boolean(row);
}

/** "Shift lead" → "shift-lead", unique among roles ("shift-lead-2", …). */
async function freeSlug(name: string): Promise<string> {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "role";
  for (let attempt = 1; attempt < 100; attempt += 1) {
    const slug = attempt === 1 ? base : `${base}-${attempt}`;
    if (!(await slugTaken(slug))) return slug;
  }
  return `${base}-${newId().slice(-6)}`;
}

function enforce(decision: { allowed: true } | { allowed: false; reason: string }) {
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
}

async function assertNameFree(name: string, exceptId?: string) {
  const [clash] = await getDb()
    .select({ _id: roles._id })
    .from(roles)
    .where(and(sql`lower(${roles.name}) = lower(${name})`, exceptId ? sql`${roles._id} <> ${exceptId}` : undefined))
    .limit(1);
  if (clash) throw new ConflictError("A role with this name already exists");
}

/** A custom role; `copyFromId` starts it from another role's permissions. */
export async function createRole(
  actor: StaffActor,
  input: { name: string; description?: string; permissions?: string[]; copyFromId?: string },
): Promise<RoleRow> {
  enforce(decideRoleWrite(actor));
  const name = input.name.trim();
  if (!name) throw new ValidationError("Role name is required");
  await assertNameFree(name);
  const source = input.copyFromId ? await requireRole(input.copyFromId) : null;
  const permissions = normalizePermissionList(input.permissions ?? source?.permissions ?? []);
  enforce(decideRolePermissionsEdit(actor, { id: "new", permissions: [] }, permissions));
  const values: Record<string, unknown> = {
    name,
    slug: await freeSlug(name),
    description: input.description?.trim() || undefined,
    permissions,
    isSystem: false,
  };
  applyFieldRules(values, ROLE_RULES, { requireAll: true });
  try {
    const [role] = await getDb()
      .insert(roles)
      .values(values as typeof roles.$inferInsert)
      .returning();
    return toRow(role!, 0);
  } catch (error) {
    throw duplicateKeyError(error, "slug") ?? error;
  }
}

/**
 * Renames, redescribes or re-permissions a role (a preset too); its slug stays.
 * The write lands only on the version the checks read, and on the one the
 * editor loaded when it says which (`expectedUpdatedAt`): a save from a stale
 * draft would otherwise silently undo a key someone else just granted (G2).
 */
export async function updateRole(
  actor: StaffActor,
  id: string,
  input: { name?: string; description?: string; permissions?: string[]; homePage?: RoleHomePage; dashboardFocus?: RoleDashboardFocus; expectedUpdatedAt?: string | null },
): Promise<{ before: RoleRow; after: RoleRow }> {
  enforce(decideRoleWrite(actor));
  const role = await requireRole(id);
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== versionOf(role)) throw roleChanged();
  const counts = await userCounts();
  const before = toRow(role, counts.get(id) ?? 0);
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new ValidationError("Role name is required");
    if (name.toLowerCase() !== role.name.toLowerCase()) await assertNameFree(name, id);
    set.name = name;
  }
  if (input.description !== undefined) set.description = input.description.trim();
  if (input.homePage !== undefined) set.homePage = input.homePage;
  if (input.dashboardFocus !== undefined) {
    set.dashboardFocus = input.dashboardFocus === "auto" ? null : input.dashboardFocus;
  }
  if (input.permissions !== undefined) {
    const permissions = normalizePermissionList(input.permissions);
    enforce(decideRolePermissionsEdit(actor, { id, permissions: before.permissions }, permissions));
    set.permissions = permissions;
  }
  if (Object.keys(set).length > 0) {
    applyFieldRules(set, ROLE_RULES);
    const result = await getDb()
      .update(roles)
      .set(set as Partial<RoleRecord>)
      .where(and(eq(roles._id, id), sameInstant(roles.updatedAt, role.updatedAt)))
      .returning({ _id: roles._id });
    if (result.length === 0) throw roleChanged();
  }
  const after = toRow(await requireRole(id), counts.get(id) ?? 0);
  return { before, after };
}

/**
 * Deletes a custom role nobody holds; a preset is never deleted. The count and
 * the delete read one snapshot in one transaction, and every assignment claims
 * the role in its own (`claimRoleForAssignment`), so an account given this
 * role meanwhile makes one of the two conflict and run again: never an account
 * left holding a role that is gone (G4).
 */
export async function deleteRole(actor: StaffActor, id: string): Promise<RoleRow> {
  enforce(decideRoleWrite(actor));
  if (!isValidId(id)) throw new NotFoundError("Role not found");
  const role = await withTransaction("role.delete", async (tx) => {
    const ctx = await loadRoleDeletionContext(id, tx);
    if (!ctx) throw new NotFoundError("Role not found");
    const decision = decideRoleDeletion(ctx.role, ctx.usersWithRole);
    if (!decision.allowed) throw new ValidationError(decision.reason);
    await tx.delete(roles).where(eq(roles._id, id));
    return ctx.role;
  });
  return toRow(role, 0);
}

// ─── Roles review 4, 7, 8, 9 ────────────────────────────────────────────────

/** Someone holding a role, as the roles page lists them (review 4). */
export interface RoleHolderRow {
  id: string;
  name: string;
  email: string;
  isOwner: boolean;
  /** The role is their main role. */
  main: boolean;
  /** Roles review 20: the role is one of their extra roles. */
  extra: boolean;
  /** The branches where it is their till role. */
  tillAt: Array<{ id: string; name: string }>;
  /** Why moving them to the asked role is refused, or null. */
  refusal: RoleHandoverRefusal | null;
}

type MoveTarget = { id: string; permissions: string[]; archived: boolean } | null;

async function moveTargetOf(id: string, tx?: Executor): Promise<{ doc: RoleRecord; facts: NonNullable<MoveTarget> } | null> {
  const doc = await findRole(id, tx);
  if (!doc) return null;
  return { doc, facts: { id: doc._id, permissions: normalizePermissionList(doc.permissions ?? []), archived: Boolean(doc.archivedAt) } };
}

async function branchNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter((id) => isValidId(id));
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}

/**
 * Who holds a role, main and till role alike, as far as the actor may see
 * them (`hidden` counts the rest). With `moveToId`, each says why moving them
 * there would be refused, and `moveRefusal` why the move as a whole would be.
 */
export async function listRoleHolders(
  actor: StaffActor,
  id: string,
  moveToId?: string,
): Promise<{ holders: RoleHolderRow[]; hidden: number; moveRefusal: RoleHandoverRefusal | null }> {
  const role = await requireRole(id);
  const holders = await loadRoleHolders(id);
  const target = moveToId === undefined ? undefined : ((await moveTargetOf(moveToId))?.facts ?? null);
  const check = checkRoleHandover(actor, { id, isSystem: role.isSystem === true }, target, holders);
  const refusalOf = new Map(check.holders.map((entry) => [entry.id, entry.refusal]));
  const visible = holders.filter((holder) =>
    canManageMember(actor, { id: holder.id, isOwner: holder.isOwner, locationIds: holder.locationIds, registerIds: holder.registerIds }),
  );
  const names = await branchNames(visible.flatMap((holder) => holder.tillAt));
  const hidden = holders.length - visible.length;
  return {
    holders: visible.map((holder) => ({
      id: holder.id,
      name: holder.name,
      email: holder.email,
      isOwner: holder.isOwner,
      main: holder.main,
      extra: holder.extra === true,
      tillAt: holder.tillAt.map((branchId) => ({ id: branchId, name: names.get(branchId) ?? "" })),
      refusal: moveToId === undefined ? null : (refusalOf.get(holder.id) ?? null),
    })),
    hidden,
    moveRefusal: check.refusal ?? (moveToId !== undefined && hidden > 0 ? "out_of_reach" : null),
  };
}

export interface RoleHandover {
  role: RoleRow;
  target: RoleRow;
  moved: Array<{ id: string; name: string; email: string; main: boolean; extra: boolean; tillAt: Array<{ id: string; name: string }> }>;
}

/**
 * Review 7: moves everyone holding a custom role to `moveToId`, then deletes
 * it, in one transaction. Each move obeys the rules of giving that role by
 * hand (role-guards `decideRoleHandover`); one person who cannot be moved
 * refuses the whole of it (409 ROLE_MOVE_REFUSED, naming them) and nothing
 * changes. The target is claimed as every assignment claims it, and the
 * deleted role is written, so a concurrent assignment of either conflicts
 * with this transaction instead of slipping past it (G4).
 */
export async function deleteRoleMovingHolders(actor: StaffActor, id: string, moveToId: string): Promise<RoleHandover> {
  enforce(decideRoleWrite(actor));
  if (!isValidId(id)) throw new NotFoundError("Role not found");
  const result = await withTransaction("role.delete_and_move", async (tx) => {
    const role = await findRole(id, tx);
    if (!role) throw new NotFoundError("Role not found");
    const target = await moveTargetOf(moveToId, tx);
    const holders = await loadRoleHolders(id, tx);
    const decision = decideRoleHandover(actor, { id, isSystem: role.isSystem === true }, target?.facts ?? null, holders);
    if (!decision.allowed) {
      const error = new ApiError(decision.reason, 409, "ROLE_MOVE_REFUSED");
      error.details = { refusal: decision.refusal, holderId: decision.holder?.id ?? null, holderName: decision.holder?.name ?? null };
      throw error;
    }
    const targetId = target!.doc._id;
    if (holders.length > 0) {
      await claimRoleForAssignment(targetId, tx);
      await tx.update(users).set({ roleId: targetId }).where(eq(users.roleId, role._id));
      // Roles review 20: as an extra role it becomes the target, unless they
      // already carry the target (main or extra): then it just goes.
      await tx.execute(sql`
        delete from ${userExtraRoles} as moving
        where moving.role_id = ${role._id}
          and (
            exists (select 1 from ${users} where ${users.id} = moving.user_id and ${users.roleId} = ${targetId})
            or exists (select 1 from ${userExtraRoles} as kept where kept.user_id = moving.user_id and kept.role_id = ${targetId})
          )
      `);
      await tx.update(userExtraRoles).set({ roleId: targetId }).where(eq(userExtraRoles.roleId, role._id));
      // Someone moved onto the target as their main role who had it as an extra keeps it once.
      await tx.execute(sql`
        delete from ${userExtraRoles} as extra
        where extra.role_id = ${targetId}
          and exists (select 1 from ${users} where ${users.id} = extra.user_id and ${users.roleId} = ${targetId})
      `);
      await tx.update(userBranchRoles).set({ roleId: targetId }).where(eq(userBranchRoles.roleId, role._id));
    }
    await tx.delete(roles).where(eq(roles._id, id));
    return { role, target: target!.doc, holders };
  });
  const names = await branchNames(result.holders.flatMap((holder) => holder.tillAt));
  const counts = await userCounts();
  return {
    role: toRow(result.role, 0),
    target: toRow(result.target, counts.get(result.target._id) ?? 0),
    moved: result.holders.map((holder) => ({
      id: holder.id,
      name: holder.name,
      email: holder.email,
      main: holder.main,
      extra: holder.extra === true,
      tillAt: holder.tillAt.map((branchId) => ({ id: branchId, name: names.get(branchId) ?? branchId })),
    })),
  };
}

/**
 * Review 7: archives a custom role (nobody new is given it; whoever holds it
 * keeps it) or restores it. Never a preset, never the role the actor holds.
 */
export async function setRoleArchived(
  actor: StaffActor,
  id: string,
  archived: boolean,
  expectedUpdatedAt?: string | null,
): Promise<{ before: RoleRow; after: RoleRow }> {
  enforce(decideRoleWrite(actor));
  const role = await requireRole(id);
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== versionOf(role)) throw roleChanged();
  const decision = decideRoleArchive(actor, { id, isSystem: role.isSystem === true });
  if (!decision.allowed) throw new ValidationError(decision.reason);
  const counts = await userCounts();
  const before = toRow(role, counts.get(id) ?? 0);
  if (before.archived !== archived) {
    const result = await getDb()
      .update(roles)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(roles._id, id), sameInstant(roles.updatedAt, role.updatedAt)))
      .returning({ _id: roles._id });
    if (result.length === 0) throw roleChanged();
  }
  return { before, after: toRow(await requireRole(id), counts.get(id) ?? 0) };
}

/**
 * Review 8: puts a preset's permissions back to what it shipped with
 * (config/permissions.config.ts). Its name, description and the rest stay.
 * The usual rule applies: the actor holds every key added or taken away.
 */
export async function resetRoleToPreset(
  actor: StaffActor,
  id: string,
  expectedUpdatedAt?: string | null,
): Promise<{ before: RoleRow; after: RoleRow }> {
  enforce(decideRoleWrite(actor));
  const role = await requireRole(id);
  const preset = role.isSystem ? presetOfRole({ slug: role.slug, isSystem: true }) : null;
  if (!preset) throw new ValidationError("Only a preset can be reset to its default");
  return updateRole(actor, id, { permissions: [...preset.permissions], ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) });
}

/** One change to a role, as its page lists them (review 9). */
export interface RoleHistoryRow {
  id: string;
  at: string;
  action: string;
  actorName: string;
  /** A permission change: the keys granted and taken away. */
  added: string[];
  removed: string[];
  fields: string[];
  summary: string;
  /** An archive (true) or a restore (false); null for anything else. */
  archived: boolean | null;
  /** A permission change made by "Reset to default". */
  reset: boolean;
}

const keysIn = (value: unknown): string[] => (Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []);

/** A role's latest changes from the Activity log, newest first. */
export async function roleHistory(id: string, limit = 8): Promise<RoleHistoryRow[]> {
  if (!isValidId(id)) throw new NotFoundError("Role not found");
  const rows = await getDb()
    .select({
      _id: auditLogs._id,
      createdAt: auditLogs.createdAt,
      action: auditLogs.action,
      userId: auditLogs.userId,
      userEmail: auditLogs.userEmail,
      before: auditLogs.changesBefore,
      after: auditLogs.changesAfter,
      fields: auditLogs.changesFields,
      summary: auditLogs.changesSummary,
      resetToDefault: sql<unknown>`${auditLogs.metadata} -> 'resetToDefault'`,
    })
    .from(auditLogs)
    .where(and(eq(auditLogs.resource, "role"), eq(auditLogs.resourceId, id)))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs._id))
    .limit(limit);
  const userIds = [...new Set(rows.map((row) => row.userId ?? "").filter(Boolean))];
  const people = userIds.length
    ? await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const nameOf = new Map(people.map((person) => [person.id, person.name ?? ""]));
  return rows.map((row) => {
    const before = keysIn(row.before?.permissions);
    const after = keysIn(row.after?.permissions);
    const permissionChange = row.action === "PERMISSION_CHANGE";
    return {
      id: row._id,
      at: new Date(row.createdAt).toISOString(),
      action: row.action,
      actorName: (row.userId ? nameOf.get(row.userId) : "") || row.userEmail || "",
      added: permissionChange ? after.filter((key) => !before.includes(key)) : [],
      removed: permissionChange ? before.filter((key) => !after.includes(key)) : [],
      fields: row.fields ?? [],
      summary: row.summary ?? "",
      archived: typeof row.after?.archived === "boolean" ? row.after.archived : null,
      reset: row.resetToDefault === true,
    };
  });
}

/**
 * The write every assignment of a role makes, inside the transaction that sets
 * the account's roles: refuses a role that no longer exists, and touches it
 * (`assignedAt`) so a concurrent `deleteRole` conflicts with that transaction
 * instead of missing the new holder. A read alone would not: two transactions
 * conflict only over a row both write. The role's `updatedAt`, the editor's
 * version (G2), stays where it is.
 */
export async function claimRoleForAssignment(roleId: string, tx: Tx): Promise<void> {
  const claimed = isValidId(roleId)
    ? await tx
        .update(roles)
        .set({ assignedAt: new Date(), updatedAt: sql`${roles.updatedAt}` })
        .where(eq(roles._id, roleId))
        .returning({ _id: roles._id })
    : [];
  if (claimed.length === 0) throw new ValidationError("That role does not exist");
}
