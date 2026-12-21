import { addDays, resolveTimeZone } from "@/lib/dates/business-time";
import {
  isWithinSignInHours,
  minutesOf,
  nextSignInOpening,
  normalizeSignInHours,
  wallClockInstant,
  zonedWeekMinute,
  type SignInHours,
} from "@/lib/auth/sign-in-hours";

/**
 * The three limits a sign-in and every session read check on top of the
 * account's status (roles review #12–#14):
 *
 * - **Access end date** (`User.accessEndsAt`): from that instant the person
 *   cannot sign in and every session of theirs ends. An outside auditor given
 *   30 days stops at the end of day 30 without anyone remembering to suspend.
 * - **Sign-in hours** (`Role.signInHours`): outside its weekly windows a
 *   sign-in is refused and an open session ends on its next request. A
 *   manager's one-time extension (`User.signInExtension.until`) lets the person
 *   in until that instant.
 * - **Required two-step verification** (`Role.requireTwoFactor`): a holder who
 *   has not set it up signs in, but is sent to set it up and can do nothing
 *   else until it is done.
 * - **Sign-in bound to the roster** (`Role.signInByRoster`, HRM P36): with HR
 *   switched on, the person signs in (and switches in at a till) only during
 *   a published shift of theirs, give or take the role's margin, or while
 *   clocked in. The server looks the shift up (`rosterOpen`); the same
 *   manager's extension lets them in. With several roles the strictest
 *   applies: any role with it on binds them, at the smallest margin.
 *
 * The Owner is never limited by any of them: nobody can lock the business out
 * of its own back office, and the Owner turns two-step on for themselves from
 * their profile. Pure, so tests pin every case.
 */

export type SignInRefusalCode = "ACCESS_ENDED" | "OUTSIDE_SIGN_IN_HOURS" | "OUTSIDE_ROSTER";

/** A role's roster rule as stored (`roles.sign_in_by_roster`, `sign_in_roster_margin_minutes`). */
export interface RoleRosterRule {
  signInByRoster?: unknown;
  signInRosterMarginMinutes?: unknown;
}

/** The margin a role's roster rule allows either side of a shift when none is stored. */
export const DEFAULT_ROSTER_MARGIN_MINUTES = 30;
export const MAX_ROSTER_MARGIN_MINUTES = 240;

export interface AccessGateFacts {
  isOwner: boolean;
  /** The account, for the roster's lookup. */
  userId?: string;
  accessEndsAt?: Date | string | null;
  /** A manager's one-time extension of the sign-in hours: good until this instant. */
  signInExtensionUntil?: Date | string | null;
  /** The role's stored value (normalized here). */
  roleSignInHours?: unknown;
  /** Roles review 20: each extra role's stored hours; every role that has hours must be open. */
  extraRoleSignInHours?: readonly unknown[];
  roleRequiresTwoFactor?: boolean | null;
  twoFactorEnabled?: boolean | null;
  /** The branches they work at (empty: every one): picks the clock their hours are read on. */
  locationIds?: readonly string[] | null;
  /** The roster rule of the main role and of each extra role (P36). */
  roleRosterRules?: ReadonlyArray<RoleRosterRule | null | undefined>;
  /**
   * What the server found on the roster now: on a published shift (within the
   * margin) or clocked in. Unset when it did not look: HR is off, no role
   * binds them, or an extension runs; then the rule does not apply.
   */
  rosterOpen?: boolean | null;
  /** When their next published shift opens, less the margin. */
  rosterOpensAt?: Date | null;
  /** The clock that shift is on. */
  rosterTimeZone?: string | null;
}

export type SignInRefusal =
  | { code: "ACCESS_ENDED"; endedAt: Date }
  | { code: "OUTSIDE_SIGN_IN_HOURS"; opensAt: Date | null; timeZone: string }
  | { code: "OUTSIDE_ROSTER"; opensAt: Date | null; timeZone: string };

function instant(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Whether the access end date has passed. */
export function hasAccessEnded(accessEndsAt: Date | string | null | undefined, now: Date): boolean {
  const ends = instant(accessEndsAt);
  return Boolean(ends && ends.getTime() <= now.getTime());
}

/** Whether the access ends within `days` from now (and has not yet). */
export function accessEndsWithin(accessEndsAt: Date | string | null | undefined, now: Date, days: number): boolean {
  const ends = instant(accessEndsAt);
  if (!ends || ends.getTime() <= now.getTime()) return false;
  return ends.getTime() - now.getTime() <= days * 24 * 60 * 60 * 1000;
}

/** Whether a manager's extension is still running. */
export function hasActiveExtension(until: Date | string | null | undefined, now: Date): boolean {
  const ends = instant(until);
  return Boolean(ends && ends.getTime() > now.getTime());
}

/**
 * Why this person may not be signed in now, or null when they may. The access
 * end date outranks the hours (an extension never revives ended access).
 */
export function signInRefusal(facts: AccessGateFacts, now: Date, timeZone: string): SignInRefusal | null {
  if (facts.isOwner) return null;
  const ends = instant(facts.accessEndsAt);
  if (ends && ends.getTime() <= now.getTime()) return { code: "ACCESS_ENDED", endedAt: ends };
  if (hasActiveExtension(facts.signInExtensionUntil, now)) return null;
  const limiting = limitingHours(facts);
  if (limiting.length > 0 && !limiting.every((hours) => isWithinSignInHours(hours, now, timeZone))) {
    return { code: "OUTSIDE_SIGN_IN_HOURS", opensAt: nextOpeningOfAll(limiting, now, timeZone), timeZone };
  }
  // P36: bound to the roster and, as the server found, on no shift and not clocked in.
  if (rosterMarginOf(facts.roleRosterRules) !== null && facts.rosterOpen === false) {
    return { code: "OUTSIDE_ROSTER", opensAt: instant(facts.rosterOpensAt), timeZone: facts.rosterTimeZone || timeZone };
  }
  return null;
}

/**
 * P36, roles review 20: the margin around a shift a person's roles allow, or
 * null when none of their roles binds sign-in to the roster. The strictest
 * applies: any role with the rule on binds them, at the smallest margin.
 */
export function rosterMarginOf(rules: ReadonlyArray<RoleRosterRule | null | undefined> | null | undefined): number | null {
  const margins = (rules ?? [])
    .filter((rule): rule is RoleRosterRule => rule?.signInByRoster === true)
    .map((rule) => {
      const margin = rule.signInRosterMarginMinutes;
      return typeof margin === "number" && Number.isInteger(margin) && margin >= 0 && margin <= MAX_ROSTER_MARGIN_MINUTES ? margin : DEFAULT_ROSTER_MARGIN_MINUTES;
    });
  return margins.length > 0 ? Math.min(...margins) : null;
}

/** Roles review 20: the hours of the main role and of each extra role, those that are on. */
function limitingHours(facts: Pick<AccessGateFacts, "roleSignInHours" | "extraRoleSignInHours">): SignInHours[] {
  return [facts.roleSignInHours, ...(facts.extraRoleSignInHours ?? [])]
    .map(normalizeSignInHours)
    .filter((hours) => hours.enabled);
}

/**
 * When every limiting role is next open at once: the first opening of any of
 * them, from now on, at which all the others are open too. With one role,
 * its own next opening. Null when none comes within the week.
 */
function nextOpeningOfAll(limiting: readonly SignInHours[], now: Date, timeZone: string): Date | null {
  if (limiting.length === 1) return nextSignInOpening(limiting[0]!, now, timeZone);
  const zone = resolveTimeZone(timeZone);
  const today = zonedWeekMinute(now, zone).date;
  const candidates: Date[] = [];
  for (let offset = 0; offset <= 8; offset += 1) {
    const date = addDays(today, offset);
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
    for (const hours of limiting) {
      for (const window of hours.windows) {
        if (window.day !== weekday) continue;
        const opens = wallClockInstant(date, minutesOf(window.from), zone);
        if (opens.getTime() > now.getTime()) candidates.push(opens);
      }
    }
  }
  candidates.sort((a, b) => a.getTime() - b.getTime());
  return candidates.find((instant) => limiting.every((hours) => isWithinSignInHours(hours, instant, zone))) ?? null;
}

/** Whether any of the person's roles has sign-in hours on: the only case the business's time zone is needed. */
export function roleHasSignInHours(roleSignInHours: unknown, extraRoleSignInHours?: readonly unknown[]): boolean {
  return limitingHours({ roleSignInHours, extraRoleSignInHours }).length > 0;
}

/** Whether this person must set up two-step verification before doing anything else. */
export function needsTwoFactorSetup(facts: Pick<AccessGateFacts, "isOwner" | "roleRequiresTwoFactor" | "twoFactorEnabled">): boolean {
  return !facts.isOwner && facts.roleRequiresTwoFactor === true && facts.twoFactorEnabled !== true;
}

/**
 * The clock a person's sign-in hours and access end date are read on: their
 * branch's zone when every branch they work at keeps the same one (a branch
 * without a zone of its own is on the business's); the business's when they
 * work at every branch, or at branches on different clocks.
 */
export function zoneForBranches(branchZones: ReadonlyArray<string | null | undefined>, businessZone: string): string {
  if (branchZones.length === 0) return businessZone;
  const zones = new Set(branchZones.map((zone) => (zone && isValidZone(zone) ? zone : businessZone)));
  return zones.size === 1 ? [...zones][0]! : businessZone;
}

function isValidZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Days before the end date that the people managing them are warned. */
export const ACCESS_END_WARNING_DAYS = 3;

export type AccessLimitDecision = { allowed: true } | { allowed: false; reason: string };

/**
 * Who may set someone's access end date or extend their sign-in hours: the
 * same people who may suspend them. Never the Owner (never limited), never
 * yourself (nobody extends their own access), and only someone holding every
 * key the member holds (lib/access/staff-rules.ts `keysBeyond`).
 */
export function decideAccessLimitChange(
  actor: { id: string; isOwner: boolean; permissions: readonly string[] },
  member: { id: string; isOwner: boolean; permissions: readonly string[] },
): AccessLimitDecision {
  if (member.isOwner) return { allowed: false, reason: "The owner's access is never limited" };
  if (member.id === actor.id) return { allowed: false, reason: "You cannot change your own access" };
  if (actor.isOwner) return { allowed: true };
  const held = new Set(actor.permissions);
  return member.permissions.every((key) => held.has(key))
    ? { allowed: true }
    : { allowed: false, reason: "You can only change the access of someone whose permissions you hold yourself" };
}
