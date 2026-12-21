import {
  effectiveTillLimits,
  LIMIT_PERMISSION,
  normalizeRoleLimits,
  ROLE_LIMIT_KEYS,
  tillLimitValue,
  type RoleLimitKey,
  type TillLimits,
} from "@/lib/access/role-limits";
import { minutesOf, normalizeSignInHours, type SignInHours } from "@/lib/auth/sign-in-hours";

/**
 * Roles review 20: more than one role per person. A person has one main role
 * (`User.roleId`) and up to `MAX_EXTRA_ROLES` extra ones (`User.extraRoleIds`).
 *
 * - **Permissions**: everything any of their roles grants
 *   (lib/access/permissions.ts `resolvePermissions`). The "outrank" rule
 *   compares that union: to change someone, you hold every key of every role
 *   they carry.
 * - **The main role alone** decides where they land after signing in and how
 *   their dashboard is laid out (`homePage`, `dashboardFocus`): one person,
 *   one home.
 * - **Till limits** (roles review 11): per limit, the most generous among
 *   their roles that hold the key it belongs to. A key held through a role
 *   comes with that role's limit: an extra role never takes anything away,
 *   as it never takes a key away.
 * - **Sign-in rules** (roles review 12 + 13): the strictest. Two-step is
 *   required when any of their roles requires it, and they may be signed in
 *   only while every role that has hours is open. These protect the business,
 *   not the person's work: an extra role must never quietly lift a rule the
 *   owner put on another. Roles whose hours never meet are refused together
 *   (`signInHoursNeverMeet`), so nobody is locked out by a combination.
 * - **A branch till role** (lib/access/branch-roles.ts) still replaces every
 *   till key (`pos.*`) at its branch, whatever their main and extra roles
 *   grant, and its limits are the ones that apply there.
 *
 * Pure and client-safe: the staff form previews with the rules the server applies.
 */

/** Most extra roles one person carries beside the main one. */
export const MAX_EXTRA_ROLES = 5;

/** The roles a person carries: the main one first, then the extras, each once. */
export function heldRoleIds(user: { roleId?: unknown; extraRoleIds?: readonly unknown[] | null }): string[] {
  const ids = [user.roleId, ...(user.extraRoleIds ?? [])].filter(Boolean).map(String);
  return [...new Set(ids)];
}

/** The extra roles as given: each once, never the main role, blanks dropped. */
export function normalizeExtraRoleIds(mainRoleId: string | null | undefined, extraRoleIds: readonly string[] | null | undefined): string[] {
  const main = mainRoleId ? String(mainRoleId).toLowerCase() : null;
  const seen = new Set<string>();
  for (const id of extraRoleIds ?? []) {
    const value = String(id).toLowerCase();
    if (!value || value === main) continue;
    seen.add(value);
  }
  return [...seen];
}

/** Whether two role sets are the same: the same main role and the same extras, in any order. */
export function sameRoleSet(
  a: { main: string | null; extras: readonly string[] },
  b: { main: string | null; extras: readonly string[] },
): boolean {
  if ((a.main ?? null) !== (b.main ?? null)) return false;
  const left = new Set(a.extras);
  const right = new Set(b.extras);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/** Two-step verification: required when any of their roles requires it. */
export function anyRoleRequiresTwoFactor(roles: ReadonlyArray<{ requireTwoFactor?: unknown } | null | undefined>): boolean {
  return roles.some((role) => role?.requireTwoFactor === true);
}

/**
 * The till limits of someone carrying several roles: per limit, the most
 * generous among the roles that hold its key; when none holds it, the main
 * role's (it grants nothing until a role holds the key). The first role is
 * the main one.
 */
export function combinedTillLimits(
  roles: ReadonlyArray<{ permissions?: readonly string[] | null; limits?: unknown } | null | undefined>,
  defaults: { discountCapPercent: number },
): TillLimits {
  const present = roles.filter((role): role is { permissions?: readonly string[] | null; limits?: unknown } => Boolean(role));
  if (present.length === 0) return effectiveTillLimits(null, defaults);
  const each = present.map((role) => ({
    permissions: role.permissions ?? [],
    limits: effectiveTillLimits(normalizeRoleLimits(role.limits), defaults),
  }));
  const pick = (key: RoleLimitKey): number => {
    const holding = each.filter((role) => role.permissions.includes(LIMIT_PERMISSION[key]));
    const from = holding.length > 0 ? holding : [each[0]!];
    return Math.max(...from.map((role) => tillLimitValue(role.limits, key)));
  };
  const orNull = (value: number) => (Number.isFinite(value) ? value : null);
  const limits = Object.fromEntries(ROLE_LIMIT_KEYS.map((key) => [key, pick(key)])) as Record<RoleLimitKey, number>;
  return {
    discountPercent: Number.isFinite(limits.maxDiscountPercent) ? limits.maxDiscountPercent : defaults.discountCapPercent,
    refundAmount: orNull(limits.maxRefundAmount),
    cashOutAmount: orNull(limits.maxCashOutAmount),
    priceChangePercent: orNull(limits.maxPriceChangePercent),
  };
}

/** The sign-in hours that limit someone: those of each of their roles that has them on. */
export function enabledSignInHours(values: readonly unknown[]): SignInHours[] {
  return values.map(normalizeSignInHours).filter((hours) => hours.enabled);
}

const MINUTES_PER_WEEK = 7 * 24 * 60;

/** The minutes of the week (Sunday 00:00 is 0) one role's hours are open, on the wall clock. */
function openMinutes(hours: SignInHours): Uint8Array {
  const open = new Uint8Array(MINUTES_PER_WEEK);
  for (const window of hours.windows) {
    const start = window.day * 1440 + minutesOf(window.from);
    const end = minutesOf(window.to);
    const length = end > minutesOf(window.from) ? end - minutesOf(window.from) : 1440 - minutesOf(window.from) + end;
    for (let minute = 0; minute < length; minute += 1) open[(start + minute) % MINUTES_PER_WEEK] = 1;
  }
  return open;
}

/**
 * Whether roles' sign-in hours never overlap in a week: someone carrying them
 * all could never sign in, since every role that has hours must be open.
 * Roles without hours limit nothing.
 */
export function signInHoursNeverMeet(values: readonly unknown[]): boolean {
  const limiting = enabledSignInHours(values);
  if (limiting.length < 2) return false;
  const maps = limiting.map(openMinutes);
  for (let minute = 0; minute < MINUTES_PER_WEEK; minute += 1) {
    if (maps.every((map) => map[minute] === 1)) return false;
  }
  return true;
}
