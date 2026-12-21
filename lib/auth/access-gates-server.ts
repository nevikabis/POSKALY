import "server-only";
import { isValidId } from "@/lib/ids";

import { and, eq, inArray, not, or, isNull } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { resolveTimeZone } from "@/lib/dates/business-time";
import {
  hasActiveExtension,
  roleHasSignInHours,
  rosterMarginOf,
  signInRefusal,
  zoneForBranches,
  type AccessGateFacts,
  type SignInRefusal,
} from "@/lib/auth/access-gates";
import { anyRoleRequiresTwoFactor } from "@/lib/access/multi-role";
import { sameInstant } from "@/lib/access/pg-helpers";
import { signInExtensionOf, userExtraRolesSql, userLocationIdsSql, userRoleSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { locations, users } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The server half of lib/auth/access-gates.ts: the business's clock, the
 * refusal a sign-in gets, and what happens to a session that is no longer
 * allowed. Used by the session hook and the session read (lib/auth/auth.ts),
 * the till's operator switch (lib/pos/operator.ts) and the staff-access job
 * (lib/auth/staff-access-job.ts).
 *
 * Sessions end through Better Auth's own adapter (lib/auth/session-revocation.ts
 * explains why a hand-written filter matched nothing), imported when needed:
 * that module reads lib/auth/auth.ts, which reads this one.
 */

/** The business's clock: Settings → General → Time zone; an unknown zone reads as UTC. */
async function businessTimeZone(): Promise<string> {
  try {
    const settings = await getSettingsLean();
    return resolveTimeZone(settings.general?.timezone);
  } catch {
    return "UTC";
  }
}

/**
 * The clock sign-in hours and an access end date are read on. With the
 * branches a person works at, their branch's own zone when they all keep the
 * same one (Settings → Branches); otherwise, and with none given, the
 * business's (lib/auth/access-gates.ts `zoneForBranches`).
 */
export async function signInTimeZone(locationIds?: readonly string[] | null): Promise<string> {
  const business = await businessTimeZone();
  const ids = (locationIds ?? []).filter((id) => isValidId(String(id)));
  if (ids.length === 0) return business;
  try {
    const branches = await getDb()
      .select({ timezone: locations.timezone })
      .from(locations)
      .where(inArray(locations._id, ids.map(String)));
    return zoneForBranches(branches.map((branch) => branch.timezone ?? undefined), business);
  } catch {
    return business;
  }
}

/**
 * Why this person may not be signed in now; the settings are read only when
 * the role has hours, the roster only when a role binds them to it (P36) and
 * no extension runs.
 */
export async function refusalFor(facts: AccessGateFacts, now = new Date()): Promise<SignInRefusal | null> {
  if (facts.isOwner) return null;
  const timeZone = roleHasSignInHours(facts.roleSignInHours, facts.extraRoleSignInHours) ? await signInTimeZone(facts.locationIds) : "UTC";
  const margin = rosterMarginOf(facts.roleRosterRules);
  if (margin === null || hasActiveExtension(facts.signInExtensionUntil, now)) return signInRefusal(facts, now, timeZone);
  // Imported when needed: a sign-in no role binds to the roster never reads HR.
  const { rosterSignInState } = await import("@/lib/hr/roster-sign-in");
  const roster = await rosterSignInState(facts.userId, now, margin);
  if (!roster) return signInRefusal(facts, now, timeZone);
  const rosterTimeZone = roster.timeZone ?? (await signInTimeZone(facts.locationIds));
  return signInRefusal({ ...facts, rosterOpen: roster.open, rosterOpensAt: roster.opensAt, rosterTimeZone }, now, timeZone);
}

/**
 * The answer a refused sign-in gets: 403 with a code the sign-in form turns
 * into a sentence in the visitor's language (lib/auth/auth-error-message.ts),
 * and for the hours, when they open next and on which clock.
 */
export function signInRefusalError(refusal: SignInRefusal): APIError {
  if (refusal.code === "ACCESS_ENDED") {
    return new APIError("FORBIDDEN", {
      code: "ACCESS_ENDED",
      message: "Your access to this business has ended. Ask your administrator if you still need it.",
      endedAt: refusal.endedAt.toISOString(),
    });
  }
  if (refusal.code === "OUTSIDE_ROSTER") {
    return new APIError("FORBIDDEN", {
      code: "OUTSIDE_ROSTER",
      message: "You can sign in only during your shift on the roster.",
      opensAt: refusal.opensAt ? refusal.opensAt.toISOString() : null,
      timeZone: refusal.timeZone,
    });
  }
  return new APIError("FORBIDDEN", {
    code: "OUTSIDE_SIGN_IN_HOURS",
    message: "You can sign in only during your working hours.",
    opensAt: refusal.opensAt ? refusal.opensAt.toISOString() : null,
    timeZone: refusal.timeZone,
  });
}

type GateRole = { signInHours?: unknown; requireTwoFactor?: boolean | null; signInByRoster?: boolean; signInRosterMarginMinutes?: number };

/** The role fields the gate reads (the session read and the till read the same ones). */
const GATE_ROLE_FIELDS = ["signInHours", "requireTwoFactor", "signInByRoster", "signInRosterMarginMinutes"] as const;

/** The user and role facts the session hook checks before minting a session. */
export async function loadGateFacts(userId: string): Promise<(AccessGateFacts & { email?: string }) | null> {
  if (!isValidId(userId)) return null;
  const [row] = await getDb()
    .select({
      email: users.email,
      isOwner: users.isOwner,
      accessEndsAt: users.accessEndsAt,
      signInExtensionUntil: users.signInExtensionUntil,
      signInExtensionGrantedById: users.signInExtensionGrantedById,
      signInExtensionGrantedByName: users.signInExtensionGrantedByName,
      signInExtensionGrantedAt: users.signInExtensionGrantedAt,
      twoFactorEnabled: users.twoFactorEnabled,
      locationIds: userLocationIdsSql(),
      role: userRoleSql<GateRole>(GATE_ROLE_FIELDS),
      // Roles review 20: the extra roles' hours, two-step and roster rules count too.
      extraRoles: userExtraRolesSql<GateRole>(GATE_ROLE_FIELDS),
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  return gateFactsOf({ ...row, id: userId, signInExtension: signInExtensionOf(row) });
}

type GateRoleRow = { signInHours?: unknown; requireTwoFactor?: unknown; signInByRoster?: unknown; signInRosterMarginMinutes?: unknown };

/** The gate's facts from a user row read with its role. */
export function gateFactsOf(row: {
  /** The account: `id` as a user row has it, `_id` as the till and the session read have it. */
  id?: unknown;
  _id?: unknown;
  email?: unknown;
  isOwner?: unknown;
  accessEndsAt?: unknown;
  signInExtension?: unknown;
  twoFactorEnabled?: unknown;
  locationIds?: unknown;
  role?: GateRoleRow | null;
  extraRoles?: ReadonlyArray<GateRoleRow | null> | null;
}): AccessGateFacts & { email?: string } {
  const extraRoles = Array.isArray(row.extraRoles) ? row.extraRoles : [];
  const extension = row.signInExtension as { until?: Date | string } | null | undefined;
  const id = row.id ?? row._id;
  return {
    email: typeof row.email === "string" ? row.email : undefined,
    isOwner: row.isOwner === true,
    userId: typeof id === "string" ? id : undefined,
    accessEndsAt: (row.accessEndsAt as Date | null | undefined) ?? null,
    signInExtensionUntil: extension?.until ?? null,
    roleSignInHours: row.role?.signInHours,
    extraRoleSignInHours: extraRoles.map((role) => role?.signInHours),
    // Roles review 20: the strictest of their roles.
    roleRequiresTwoFactor: anyRoleRequiresTwoFactor([row.role, ...extraRoles]),
    twoFactorEnabled: row.twoFactorEnabled === true,
    locationIds: Array.isArray(row.locationIds) ? row.locationIds.map(String) : [],
    // P36: every role's roster rule; the strictest applies.
    roleRosterRules: [row.role, ...extraRoles],
  };
}

/** Signs a user out everywhere. Returns how many sessions ended. */
export async function deleteUserSessions(userId: string): Promise<number> {
  if (!isValidId(userId)) return 0;
  const { revokeAllSessions } = await import("@/lib/auth/session-revocation");
  return revokeAllSessions(userId);
}

/**
 * Writes the passing of a person's access end date to the Activity log, once
 * per end date, and signs them out everywhere. The flag is claimed before the
 * entry is written, so the session read, the till and the job racing each
 * other log it once. Never throws.
 */
export async function recordAccessEnded(userId: string, endedAt: Date): Promise<boolean> {
  try {
    if (!isValidId(userId)) return false;
    const [user] = await getDb()
      .update(users)
      .set({ accessEndLoggedFor: endedAt })
      .where(
        and(
          eq(users.id, userId),
          sameInstant(users.accessEndsAt, endedAt),
          or(isNull(users.accessEndLoggedFor), not(sameInstant(users.accessEndLoggedFor, endedAt))),
        ),
      )
      .returning({ email: users.email, name: users.name });
    const ended = await deleteUserSessions(userId);
    if (!user) return false;
    const email = user.email ?? "an account";
    await audit(createSystemAuditContext(), {
      action: "STATUS_CHANGE",
      resource: "user",
      resourceId: userId,
      resourceName: email,
      changes: {
        before: { access: "active" },
        after: { access: "ended" },
        fields: ["accessEndsAt"],
        summary: `The access of ${email} ended on its end date${ended > 0 ? `; ${ended} open session${ended === 1 ? "" : "s"} ended` : ""}.`,
      },
      metadata: { accessEndsAt: endedAt.toISOString(), sessionsEnded: ended },
    });
    return true;
  } catch (error) {
    console.error("[Access] Could not record an access end:", error);
    return false;
  }
}

/**
 * What a session read does with a session that is no longer allowed: the
 * person's access ended (every session ends, the end is logged), or the hours
 * closed (this session ends). Fire-and-forget from the read; never throws.
 */
export async function endRefusedSession(
  session: { id: string; userId: string },
  refusal: SignInRefusal,
): Promise<void> {
  try {
    if (refusal.code === "ACCESS_ENDED") {
      await recordAccessEnded(session.userId, refusal.endedAt);
      return;
    }
    const { revokeSession } = await import("@/lib/auth/session-revocation");
    await revokeSession(session.userId, session.id);
  } catch (error) {
    console.error("[Access] Could not end a refused session:", error);
  }
}
