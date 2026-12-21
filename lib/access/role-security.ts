import "server-only";
import { isValidId } from "@/lib/ids";

import { and, count, eq, inArray, ne, or, sql } from "drizzle-orm";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { decideRolePermissionsEdit, decideRoleWrite, keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { DEFAULT_ROSTER_MARGIN_MINUTES } from "@/lib/auth/access-gates";
import { normalizeSignInHours, type SignInHours } from "@/lib/auth/sign-in-hours";
import { hrOn } from "@/lib/hr/hr-switch";
import { expandPermissionKeys } from "@/config/permissions.config";
import { heldRoleIds, signInHoursNeverMeet } from "@/lib/access/multi-role";
import { sameInstant } from "@/lib/access/pg-helpers";
import { userExtraRoleIdsSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { roles, userExtraRoles, users } from "@/lib/pg/schema";

/**
 * A role's sign-in security (roles review 12 + 13): its weekly sign-in hours
 * and whether its holders must use two-step verification. Read and written
 * here, apart from the role's name and permissions (lib/access/roles.ts), and
 * versioned on its own (`securityUpdatedAt`), written without moving the
 * role's `updatedAt`: saving these never voids a permission draft open beside
 * them, and vice versa.
 *
 * The same rules as any role write (lib/access/staff-rules.ts): only someone
 * who works at every branch changes a role, and nobody changes the role they
 * hold — a slip in its hours would lock its editor out. As with its keys,
 * only someone holding every key the role grants changes these: a manager
 * does not put hours on the people who outrank them. The Owner is never
 * limited by either, so the Owner cannot be locked out by them.
 *
 * HRM P36 adds a third rule: sign-in bound to the roster (its holders sign in
 * only during a published shift of theirs, give or take the margin, or while
 * clocked in). It is offered while HR is switched on and applies only then.
 */

export interface RoleSecurity {
  roleId: string;
  signInHours: SignInHours;
  requireTwoFactor: boolean;
  /** P36: sign in only around a published shift of theirs, or while clocked in. */
  signInByRoster: boolean;
  /** Minutes either side of the shift. */
  signInRosterMarginMinutes: number;
  /** Whether HR is switched on: off, the roster rule is neither offered nor applied. */
  rosterAvailable: boolean;
  /** The holders who have not set up two-step yet (shown when it is required). */
  holdersWithoutTwoFactor: number;
  /** The editor sends it back with a save; a save over someone else's is refused. */
  version: string | null;
}

type SecurityDoc = {
  _id: string;
  name: string;
  permissions?: string[];
  signInHours?: unknown;
  requireTwoFactor?: boolean;
  signInByRoster?: boolean;
  signInRosterMarginMinutes?: number;
  securityUpdatedAt?: Date | null;
};

const versionOf = (role: SecurityDoc) => (role.securityUpdatedAt ? new Date(role.securityUpdatedAt).toISOString() : null);

async function loadRole(id: string): Promise<SecurityDoc> {
  if (!isValidId(id)) throw new NotFoundError("Role not found");
  const [role] = await getDb()
    .select({
      _id: roles._id,
      name: roles.name,
      permissions: roles.permissions,
      signInHours: roles.signInHours,
      requireTwoFactor: roles.requireTwoFactor,
      signInByRoster: roles.signInByRoster,
      signInRosterMarginMinutes: roles.signInRosterMarginMinutes,
      securityUpdatedAt: roles.securityUpdatedAt,
    })
    .from(roles)
    .where(eq(roles._id, id))
    .limit(1);
  if (!role) throw new NotFoundError("Role not found");
  return { ...role, requireTwoFactor: role.requireTwoFactor ?? undefined };
}

function toSecurity(role: SecurityDoc, holdersWithoutTwoFactor: number, rosterAvailable: boolean): RoleSecurity {
  return {
    roleId: role._id,
    signInHours: normalizeSignInHours(role.signInHours),
    requireTwoFactor: role.requireTwoFactor === true,
    signInByRoster: role.signInByRoster === true,
    signInRosterMarginMinutes: role.signInRosterMarginMinutes ?? DEFAULT_ROSTER_MARGIN_MINUTES,
    rosterAvailable,
    holdersWithoutTwoFactor,
    version: versionOf(role),
  };
}

/** The role as someone's main role or (roles review 20) one of their extra ones: a condition on `users`. */
function holdsAsMainOrExtra(roleId: string) {
  return or(
    eq(users.roleId, roleId),
    sql`exists (select 1 from ${userExtraRoles} where ${userExtraRoles.userId} = ${users.id} and ${userExtraRoles.roleId} = ${roleId})`,
  );
}

/** Holders of the role (not the Owner) without two-step on: as their main role or (roles review 20) an extra one. */
async function countWithoutTwoFactor(roleId: string): Promise<number> {
  const [row] = await getDb()
    .select({ count: count() })
    .from(users)
    .where(and(holdsAsMainOrExtra(roleId), ne(users.isOwner, true), ne(users.twoFactorEnabled, true)));
  return row?.count ?? 0;
}

export async function getRoleSecurity(id: string): Promise<RoleSecurity> {
  const role = await loadRole(id);
  return toSecurity(role, await countWithoutTwoFactor(id), await hrOn());
}

function enforce(decision: { allowed: true } | { allowed: false; reason: string }) {
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
}

/**
 * Roles review 20: new hours on a role must still meet the hours of every
 * other role its holders carry (main and extra), or those people could never
 * sign in again. Refused naming how many.
 */
async function assertHoursStillMeet(roleId: string, hours: unknown): Promise<void> {
  const holders = await getDb()
    .select({ roleId: users.roleId, extraRoleIds: userExtraRoleIdsSql() })
    .from(users)
    .where(and(holdsAsMainOrExtra(roleId), ne(users.isOwner, true)));
  const others = [...new Set(holders.flatMap((holder) => heldRoleIds(holder)).filter((other) => other !== roleId))];
  if (others.length === 0) return;
  const rows = await getDb().select({ _id: roles._id, signInHours: roles.signInHours }).from(roles).where(inArray(roles._id, others));
  const hoursOf = new Map(rows.map((row) => [row._id, row.signInHours ?? undefined]));
  const lockedOut = holders.filter((holder) =>
    signInHoursNeverMeet([hours, ...heldRoleIds(holder).filter((other) => other !== roleId).map((other) => hoursOf.get(other))]),
  ).length;
  if (lockedOut > 0) {
    throw new ValidationError(
      `These hours never overlap with the hours of another role ${lockedOut} ${lockedOut === 1 ? "person carries" : "people carry"}, so they could never sign in. Change those roles' hours first.`,
    );
  }
}

/** "Mon 09:00–18:00, Sat 10:00–14:00" for the log. */
export function describeSignInHours(hours: SignInHours): string {
  if (!hours.enabled) return "any time";
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return hours.windows.map((window) => `${names[window.day]} ${window.from}–${window.to}`).join(", ");
}

export async function updateRoleSecurity(
  actor: StaffActor,
  id: string,
  /** `signInHours` as the route validated it (lib/auth/sign-in-hours.ts `SignInHoursSchema`). */
  input: {
    signInHours?: unknown;
    requireTwoFactor?: boolean;
    signInByRoster?: boolean;
    signInRosterMarginMinutes?: number;
    expectedVersion?: string | null;
  },
  context: AuditContext,
): Promise<RoleSecurity> {
  enforce(decideRoleWrite(actor));
  const role = await loadRole(id);
  // The "nobody edits the role they hold" half of the permission rule; no key changes here.
  enforce(decideRolePermissionsEdit(actor, { id, permissions: [] }, []));
  if (keysBeyond(actor, expandPermissionKeys(role.permissions)).length > 0) {
    throw new AuthorizationError("You can only change the sign-in rules of a role whose permissions you hold yourself");
  }
  if (input.expectedVersion !== undefined && input.expectedVersion !== versionOf(role)) {
    throw new ApiError(
      "Someone else saved this role's sign-in rules while you were editing them. Reload and make your change again.",
      409,
      "ROLE_CHANGED",
    );
  }
  const before = toSecurity(role, 0, false);
  const set: Record<string, unknown> = { securityUpdatedAt: new Date() };
  if (input.signInHours !== undefined) set.signInHours = normalizeSignInHours(input.signInHours);
  if (input.requireTwoFactor !== undefined) set.requireTwoFactor = input.requireTwoFactor;
  if (input.signInByRoster !== undefined) set.signInByRoster = input.signInByRoster;
  if (input.signInRosterMarginMinutes !== undefined) set.signInRosterMarginMinutes = input.signInRosterMarginMinutes;
  if (set.signInHours) await assertHoursStillMeet(id, set.signInHours);
  // Written without moving the role's `updatedAt` (the permission editor's version).
  const result = await getDb()
    .update(roles)
    .set({ ...(set as Partial<typeof roles.$inferInsert>), updatedAt: sql`${roles.updatedAt}` })
    .where(and(eq(roles._id, id), sameInstant(roles.securityUpdatedAt, role.securityUpdatedAt)))
    .returning({ _id: roles._id });
  if (result.length === 0) {
    throw new ApiError("Someone else saved this role's sign-in rules at the same time. Reload and try again.", 409, "ROLE_CHANGED");
  }
  const after = await getRoleSecurity(id);

  const hoursChanged = JSON.stringify(before.signInHours) !== JSON.stringify(after.signInHours);
  const twoFactorChanged = before.requireTwoFactor !== after.requireTwoFactor;
  const rosterChanged =
    before.signInByRoster !== after.signInByRoster || (after.signInByRoster && before.signInRosterMarginMinutes !== after.signInRosterMarginMinutes);
  if (hoursChanged || twoFactorChanged || rosterChanged) {
    await audit(context, {
      action: "UPDATE",
      resource: "role",
      resourceId: id,
      resourceName: role.name,
      changes: {
        before: {
          signInHours: describeSignInHours(before.signInHours),
          requireTwoFactor: before.requireTwoFactor,
          signInByRoster: before.signInByRoster,
          signInRosterMarginMinutes: before.signInRosterMarginMinutes,
        },
        after: {
          signInHours: describeSignInHours(after.signInHours),
          requireTwoFactor: after.requireTwoFactor,
          signInByRoster: after.signInByRoster,
          signInRosterMarginMinutes: after.signInRosterMarginMinutes,
        },
        fields: [
          ...(hoursChanged ? ["signInHours"] : []),
          ...(twoFactorChanged ? ["requireTwoFactor"] : []),
          ...(rosterChanged ? ["signInByRoster", "signInRosterMarginMinutes"] : []),
        ],
        summary: [
          hoursChanged ? `sign-in hours: ${describeSignInHours(after.signInHours)}` : "",
          twoFactorChanged
            ? after.requireTwoFactor
              ? `two-step verification now required (${after.holdersWithoutTwoFactor} holder${after.holdersWithoutTwoFactor === 1 ? "" : "s"} still to set it up)`
              : "two-step verification no longer required"
            : "",
          rosterChanged
            ? after.signInByRoster
              ? `sign-in only during their shift on the roster (± ${after.signInRosterMarginMinutes} min)`
              : "sign-in no longer bound to the roster"
            : "",
        ]
          .filter(Boolean)
          .join("; "),
      },
    });
  }
  return after;
}
