import "server-only";

import { eq, inArray } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { requireStaffMember } from "@/lib/access/team-users";
import type { StaffActor } from "@/lib/access/staff-rules";
import { decideAccessLimitChange } from "@/lib/auth/access-gates";
import { signInTimeZone } from "@/lib/auth/access-gates-server";
import {
  MAX_SIGN_IN_EXTENSION_MINUTES,
  minutesOf,
  normalizeSignInHours,
  wallClockInstant,
  type SignInHours,
} from "@/lib/auth/sign-in-hours";
import { businessDay, businessMinuteOfDay } from "@/lib/dates/business-time";
import { heldRoleIds } from "@/lib/access/multi-role";
import { userExtraRoleIdsSql, userLocationIdsSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { roles, users } from "@/lib/pg/schema";

/**
 * A staff member's access limits, on their staff page (roles review 12 + 14):
 *
 * - the access end date: from that date and time (on the business's clock)
 *   they cannot sign in and their sessions end; extended or removed here;
 * - a one-time extension of their role's sign-in hours, until an instant a
 *   manager picks (at most 12 hours ahead); it simply runs out.
 *
 * Changed by whoever may suspend them (lib/auth/access-gates.ts
 * `decideAccessLimitChange`); every change is written to the Activity log.
 */

export interface StaffAccess {
  accessEndsAt: string | null;
  /** The end on the business's clock, as the form shows it. */
  accessEnds: { date: string; time: string } | null;
  timeZone: string;
  extension: { until: string; grantedByName: string } | null;
  /**
   * Their role's sign-in hours: an extension is offered only when they are on.
   * With several roles (roles review 20), the first of them that has hours,
   * the main role first; every one that has hours must be open at once.
   */
  roleSignInHours: SignInHours;
  /** Roles review 20: how many of their roles have sign-in hours on. */
  rolesWithHours: number;
  canChange: boolean;
}

type AccessDoc = {
  _id: string;
  email: string;
  accessEndsAt?: Date | null;
  signInExtension?: { until?: Date; grantedByName?: string } | null;
  roleId?: string | null;
  extraRoleIds?: string[];
  /** Their branches: whose clock the end date and hours are on. */
  locationIds?: string[];
};

const branchesOf = (doc: Pick<AccessDoc, "locationIds">) => (doc.locationIds ?? []).map(String);

const pad = (value: number) => String(value).padStart(2, "0");

function clockOf(instant: Date, timeZone: string): { date: string; time: string } {
  const minute = businessMinuteOfDay(instant, timeZone);
  return { date: businessDay(instant, timeZone), time: `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}` };
}

async function loadAccess(id: string): Promise<AccessDoc> {
  const [row] = await getDb()
    .select({
      _id: users.id,
      email: users.email,
      accessEndsAt: users.accessEndsAt,
      signInExtensionUntil: users.signInExtensionUntil,
      signInExtensionGrantedByName: users.signInExtensionGrantedByName,
      roleId: users.roleId,
      extraRoleIds: userExtraRoleIdsSql(),
      locationIds: userLocationIdsSql(),
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!row) throw new ValidationError("Staff member not found");
  const { signInExtensionUntil, signInExtensionGrantedByName, ...doc } = row;
  return {
    ...doc,
    signInExtension: signInExtensionUntil ? { until: signInExtensionUntil, grantedByName: signInExtensionGrantedByName ?? "" } : null,
  };
}

/** Roles review 20: the sign-in hours of every role they carry that has them on, the main role first. */
async function heldHours(doc: AccessDoc): Promise<SignInHours[]> {
  const ids = heldRoleIds(doc);
  if (ids.length === 0) return [];
  const rows = await getDb().select({ _id: roles._id, signInHours: roles.signInHours }).from(roles).where(inArray(roles._id, ids));
  const byId = new Map(rows.map((row) => [row._id, row.signInHours ?? undefined]));
  return ids.map((roleId) => normalizeSignInHours(byId.get(roleId))).filter((hours) => hours.enabled);
}

async function toAccess(doc: AccessDoc, canChange: boolean, now = new Date()): Promise<StaffAccess> {
  const timeZone = await signInTimeZone(branchesOf(doc));
  const hours = await heldHours(doc);
  const until = doc.signInExtension?.until ? new Date(doc.signInExtension.until) : null;
  return {
    accessEndsAt: doc.accessEndsAt ? new Date(doc.accessEndsAt).toISOString() : null,
    accessEnds: doc.accessEndsAt ? clockOf(new Date(doc.accessEndsAt), timeZone) : null,
    timeZone,
    extension: until && until.getTime() > now.getTime() ? { until: until.toISOString(), grantedByName: doc.signInExtension?.grantedByName ?? "" } : null,
    roleSignInHours: hours[0] ?? normalizeSignInHours(null),
    rolesWithHours: hours.length,
    canChange,
  };
}

/** The member the actor may change, or why not. */
async function requireChangeable(actor: StaffActor, id: string) {
  const member = await requireStaffMember(actor, id);
  const decision = decideAccessLimitChange(actor, member);
  return { member, decision };
}

export async function getStaffAccess(actor: StaffActor, id: string): Promise<StaffAccess> {
  const { decision } = await requireChangeable(actor, id);
  // Roles review 19: changing someone's access is the suspend key's (the routes require it).
  const holdsKey = actor.isOwner || actor.permissions.includes("staff.suspend");
  return toAccess(await loadAccess(id), decision.allowed && holdsKey);
}

function enforce(decision: { allowed: true } | { allowed: false; reason: string }) {
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
}

/**
 * The instant an end date and time stands for, on the clock of the branches
 * they work at (the business's when those differ or are every branch); one
 * already past is refused (that is a suspension, not an end date). The staff
 * form checks it before creating the account.
 */
export async function resolveAccessEnd(
  end: { date: string; time: string } | null | undefined,
  now = new Date(),
  locationIds?: readonly string[] | null,
): Promise<Date | null> {
  if (!end) return null;
  const endsAt = wallClockInstant(end.date, minutesOf(end.time), await signInTimeZone(locationIds));
  if (endsAt.getTime() <= now.getTime()) {
    throw new ValidationError({ accessEnds: ["Pick a date and time still to come; to stop their access now, suspend them"] });
  }
  return endsAt;
}

/**
 * Sets, moves or removes the access end date. A date already past ends their
 * sessions at once (the next request would anyway; this does not wait for it).
 */
export async function setStaffAccessEnd(
  actor: StaffActor,
  id: string,
  end: { date: string; time: string } | null,
  context: AuditContext,
  now = new Date(),
): Promise<StaffAccess> {
  const { member, decision } = await requireChangeable(actor, id);
  enforce(decision);
  const before = await loadAccess(id);
  const timeZone = await signInTimeZone(branchesOf(before));
  const endsAt = await resolveAccessEnd(end, now, branchesOf(before));
  // A new date gets its own warning and its own log line.
  await getDb()
    .update(users)
    .set({ accessEndsAt: endsAt, accessEndWarnedFor: null, accessEndLoggedFor: null })
    .where(eq(users.id, id));
  const previous = before.accessEndsAt ? new Date(before.accessEndsAt).toISOString() : null;
  const next = endsAt ? endsAt.toISOString() : null;
  if (previous !== next) {
    const shown = end ? `${end.date} ${end.time} (${timeZone})` : "";
    await audit(context, {
      action: "UPDATE",
      resource: "user",
      resourceId: id,
      resourceName: member.email,
      changes: {
        before: { accessEndsAt: previous },
        after: { accessEndsAt: next },
        fields: ["accessEndsAt"],
        summary: !next
          ? `Removed the access end date of ${member.email}: their access no longer ends`
          : previous
            ? `Moved the access end date of ${member.email} to ${shown}`
            : `Set the access of ${member.email} to end on ${shown}`,
      },
    });
  }
  return toAccess(await loadAccess(id), true, now);
}

/**
 * A one-time leave to be signed in outside their role's hours, for `minutes`
 * from now. Replaces any extension running; it simply runs out.
 */
export async function grantSignInExtension(
  actor: StaffActor & { name?: string },
  id: string,
  minutes: number,
  context: AuditContext,
  now = new Date(),
): Promise<StaffAccess> {
  const { member, decision } = await requireChangeable(actor, id);
  enforce(decision);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_SIGN_IN_EXTENSION_MINUTES) {
    throw new ValidationError({ minutes: [`An extension is 1 to ${MAX_SIGN_IN_EXTENSION_MINUTES} minutes`] });
  }
  const doc = await loadAccess(id);
  if ((await heldHours(doc)).length === 0) {
    throw new ValidationError("Their role has no sign-in hours, so there is nothing to extend");
  }
  const until = new Date(now.getTime() + minutes * 60_000);
  await getDb()
    .update(users)
    .set({
      signInExtensionUntil: until,
      signInExtensionGrantedById: actor.id,
      signInExtensionGrantedByName: (actor.name ?? "").trim(),
      signInExtensionGrantedAt: now,
    })
    .where(eq(users.id, id));
  await audit(context, {
    action: "UPDATE",
    resource: "user",
    resourceId: id,
    resourceName: member.email,
    changes: {
      after: { signInExtensionUntil: until.toISOString() },
      fields: ["signInExtension"],
      summary: `Let ${member.email} sign in outside their role's hours for ${minutes} minute${minutes === 1 ? "" : "s"}, until ${until.toISOString()}`,
    },
    metadata: { minutes },
  });
  return toAccess(await loadAccess(id), true, now);
}

/** Ends an extension early. Outside their hours, their sessions end with it. */
export async function clearSignInExtension(actor: StaffActor, id: string, context: AuditContext): Promise<StaffAccess> {
  const { member, decision } = await requireChangeable(actor, id);
  enforce(decision);
  const doc = await loadAccess(id);
  if (!doc.signInExtension) return toAccess(doc, true);
  await getDb()
    .update(users)
    .set({ signInExtensionUntil: null, signInExtensionGrantedById: null, signInExtensionGrantedByName: null, signInExtensionGrantedAt: null })
    .where(eq(users.id, id));
  await audit(context, {
    action: "UPDATE",
    resource: "user",
    resourceId: id,
    resourceName: member.email,
    changes: { fields: ["signInExtension"], summary: `Ended the sign-in extension of ${member.email}` },
  });
  return toAccess(await loadAccess(id), true);
}
