import "server-only";
import { isValidId } from "@/lib/ids";

import { and, eq, inArray, sql } from "drizzle-orm";
import { ApiError, AuthorizationError, NotFoundError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import {
  decideRoleLimitsEdit,
  effectiveTillLimits,
  normalizeRoleLimits,
  ROLE_LIMIT_KEYS,
  type RoleLimits,
  type TillLimits,
} from "@/lib/access/role-limits";
import { decideRoleWrite, keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { combinedTillLimits } from "@/lib/access/multi-role";
import { expandPermissionKeys } from "@/config/permissions.config";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { sameInstant } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * A role's limits at the till (roles review 11, rules in
 * lib/access/role-limits.ts): read and written here, apart from its name and
 * permissions (lib/access/roles.ts), and versioned on its own
 * (`limitsUpdatedAt`), written without moving the role's `updatedAt`, as its
 * sign-in rules are (lib/access/role-security.ts): saving limits never voids
 * a permission draft open beside them.
 *
 * The rules of any role write: only someone who works at every branch, never
 * on the role they hold, only on a role whose keys they all hold themselves;
 * and a limit is moved only within the editor's own (`decideRoleLimitsEdit`).
 * The Owner passes them all.
 */

export interface RoleLimitsView {
  roleId: string;
  limits: RoleLimits;
  /** What its holders work under, the defaults filled in. */
  effective: TillLimits;
  /** The business-wide defaults an empty limit falls back to. */
  defaults: { discountCapPercent: number };
  /** The business's currency, for the amounts. */
  currency: string;
  /** The editor's own limits: they set nothing beyond them. Null for the Owner. */
  editorLimits: TillLimits | null;
  version: string | null;
}

type LimitsDoc = { _id: string; name: string; permissions?: string[]; limits?: unknown; limitsUpdatedAt?: Date | null };

const versionOf = (role: LimitsDoc) => (role.limitsUpdatedAt ? new Date(role.limitsUpdatedAt).toISOString() : null);

async function loadRole(id: string): Promise<LimitsDoc> {
  if (!isValidId(id)) throw new NotFoundError("Role not found");
  const [role] = await getDb()
    .select({ _id: roles._id, name: roles.name, permissions: roles.permissions, limits: roles.limits, limitsUpdatedAt: roles.limitsUpdatedAt })
    .from(roles)
    .where(eq(roles._id, id))
    .limit(1);
  if (!role) throw new NotFoundError("Role not found");
  return role;
}

async function businessDefaults(): Promise<{ defaults: { discountCapPercent: number }; currency: string }> {
  const settings = await getSettingsLean();
  return {
    defaults: { discountCapPercent: normalizePosSettings(settings.pos).discountCapPercent },
    currency: settings.general?.defaultCurrency || "USD",
  };
}

/**
 * The editor's own limits: their main role's and (roles review 20) their extra
 * roles', combined as at a till; the roles page is not at a branch, so no
 * till role applies.
 */
async function editorLimits(actor: StaffActor, defaults: { discountCapPercent: number }): Promise<TillLimits | null> {
  if (actor.isOwner) return null;
  const ids = [...new Set([actor.roleId, ...(actor.roleIds ?? [])].filter((id): id is string => Boolean(id) && isValidId(id!)))];
  if (ids.length === 0) return effectiveTillLimits(normalizeRoleLimits(null), defaults);
  const rows = await getDb()
    .select({ _id: roles._id, permissions: roles.permissions, limits: roles.limits })
    .from(roles)
    .where(inArray(roles._id, ids));
  const byId = new Map(rows.map((row) => [row._id, row]));
  return combinedTillLimits(ids.map((id) => byId.get(id) ?? null), defaults);
}

export async function getRoleLimits(actor: StaffActor, id: string): Promise<RoleLimitsView> {
  const [role, business] = await Promise.all([loadRole(id), businessDefaults()]);
  const limits = normalizeRoleLimits(role.limits);
  return {
    roleId: role._id,
    limits,
    effective: effectiveTillLimits(limits, business.defaults),
    defaults: business.defaults,
    currency: business.currency,
    editorLimits: await editorLimits(actor, business.defaults),
    version: versionOf(role),
  };
}

function enforce(decision: { allowed: true } | { allowed: false; reason: string }) {
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
}

const describe = (limits: RoleLimits, currency: string) =>
  ROLE_LIMIT_KEYS.map((key) => {
    const value = limits[key];
    if (value === undefined || value === null) return `${key}: default`;
    return `${key}: ${value}${key.endsWith("Percent") ? "%" : ` ${currency}`}`;
  }).join(", ");

/** Replaces the role's limits (a key left out or null goes back to the default). */
export async function updateRoleLimits(
  actor: StaffActor,
  id: string,
  input: { limits: RoleLimits; expectedVersion?: string | null },
  context: AuditContext,
): Promise<RoleLimitsView> {
  enforce(decideRoleWrite(actor));
  const [role, business] = await Promise.all([loadRole(id), businessDefaults()]);
  if (!actor.isOwner && keysBeyond(actor, expandPermissionKeys(role.permissions)).length > 0) {
    throw new AuthorizationError("You can only change the limits of a role whose permissions you hold yourself");
  }
  const before = normalizeRoleLimits(role.limits);
  const after = normalizeRoleLimits(input.limits);
  const editor = await editorLimits(actor, business.defaults);
  enforce(
    decideRoleLimitsEdit(
      { isOwner: actor.isOwner, roleId: actor.roleId ?? null, roleIds: actor.roleIds ?? [], limits: editor ?? effectiveTillLimits(null, business.defaults) },
      { id },
      before,
      after,
      business.defaults,
    ),
  );
  if (input.expectedVersion !== undefined && input.expectedVersion !== versionOf(role)) {
    throw new ApiError("Someone else saved this role's limits while you were editing them. Reload and make your change again.", 409, "ROLE_CHANGED");
  }
  const changed = ROLE_LIMIT_KEYS.filter((key) => (before[key] ?? null) !== (after[key] ?? null));
  if (changed.length > 0) {
    // Written without moving the role's `updatedAt` (the permission editor's version).
    const result = await getDb()
      .update(roles)
      .set({
        limits: Object.keys(after).length > 0 ? after : null,
        limitsUpdatedAt: new Date(),
        updatedAt: sql`${roles.updatedAt}`,
      })
      .where(and(eq(roles._id, id), sameInstant(roles.limitsUpdatedAt, role.limitsUpdatedAt)))
      .returning({ _id: roles._id });
    if (result.length === 0) {
      throw new ApiError("Someone else saved this role's limits at the same time. Reload and try again.", 409, "ROLE_CHANGED");
    }
    await audit(context, {
      action: "UPDATE",
      resource: "role",
      resourceId: id,
      resourceName: role.name,
      changes: {
        before: { limits: describe(before, business.currency) },
        after: { limits: describe(after, business.currency) },
        fields: changed.map((key) => `limits.${key}`),
        summary: `Till limits of ${role.name}: ${describe(after, business.currency)}`,
      },
    });
  }
  return getRoleLimits(actor, id);
}
