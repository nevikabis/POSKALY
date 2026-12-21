import "server-only";
import { isValidId, newId } from "@/lib/ids";

import { and, eq, inArray, sql } from "drizzle-orm";
import { USER_ACCOUNT_STATUS, type UserAccountStatus } from "@/config/app.config";
import { DEMO_ACCOUNTS } from "@/config/demo-credentials";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { staffRecords } from "@/lib/access/staff-records";
import { resolvePermissions } from "@/lib/access/permissions";
import { claimRoleForAssignment } from "@/lib/access/roles";
import {
  decideRemoval,
  decideRoleSetChange,
  decideStatusChange,
  loadTeamChangeContext,
} from "@/lib/access/role-guards";
import { expandPermissionKeys } from "@/config/permissions.config";
import { anyRoleRequiresTwoFactor, MAX_EXTRA_ROLES, normalizeExtraRoleIds, sameRoleSet, signInHoursNeverMeet } from "@/lib/access/multi-role";
import {
  canManageMember,
  decideRolesAssignment,
  decidePasswordForMember,
  decideScopeAssignment,
  decideStaffEditKeys,
  keysBeyond,
  type Decision,
  type StaffActor,
  type StaffMemberFacts,
} from "@/lib/access/staff-rules";
import { applyFieldRules, type FieldRule } from "@/lib/access/field-rules";
import { duplicateKeyError } from "@/lib/access/pg-helpers";
import {
  setUserExtraRoles,
  setUserLocations,
  setUserRegisters,
  userExtraRolesSql,
  userHasPasswordSql,
  userLocationIdsSql,
  userRegisterIdsSql,
  userRoleSql,
} from "@/lib/access/user-records";
import { getActivePasswordPolicy, getAuthContext } from "@/lib/auth/auth";
import { checkPasswordPolicyDetailed, passwordProblemError } from "@/lib/auth/password-policy";
import { passwordContextFor } from "@/lib/auth/password-context";
import { upsertCredentialPassword } from "@/lib/auth/auth-credentials";
import { notifyPasswordChanged } from "@/lib/auth/password-changed-notice";
import { clearLockoutsForEmail } from "@/lib/auth/login-lockout";
import { deleteUserAuthRecords, revokeAllSessions } from "@/lib/auth/session-revocation";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { defaultBranchFor } from "@/lib/access/default-branch";
import { normalizeSalesTargets, SALES_TARGET_PERIODS, type SalesTargets } from "@/lib/dashboard/till-home";
import { assertLocationsInScope, listLocations } from "@/lib/locations/locations";
import { assertRegistersInScope } from "@/lib/locations/registers";
import { setCommissionRate, type CommissionRateResult } from "@/lib/hr/commission-rates";
import { ensureEmployeeForUser } from "@/lib/hr/employee-core";
import { addNoteToLogin, notesOfLogin } from "@/lib/hr/employee-note-store";
import { hrOn } from "@/lib/hr/hr-switch";
import { writePersonFields, type PersonFields } from "@/lib/hr/person-fields";
import { getDb } from "@/lib/pg/client";
import { employees, roles, users } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Staff: the one writer of the staff fields of `users` and its lists (the
 * Team page, M2's staff screens, the profile). The guards it applies, in order:
 *
 *  - who the actor may see (`canManageMember`): a 404 for anyone else;
 *  - F1's Owner guards (lib/access/role-guards.ts): the Owner is never
 *    touched, nobody changes their own role or status, one active owner stays;
 *  - what the actor may give (lib/access/staff-rules.ts): only roles,
 *    branches and registers within their own, and only to someone they
 *    outrank.
 *
 * A role is changed here and nowhere else (`updateStaffMember`), so every
 * demotion goes through the guards. Passwords never pass through: a first
 * password is hashed straight into Better Auth's credential, and an
 * invitation is F1's emailed link (lib/auth/account-access.ts).
 */

const DEMO_PASSWORDS: readonly string[] = Object.values(DEMO_ACCOUNTS).map((account) => account.password);

/** What the staff account schema did to a value on its way in (models/user.model.ts). */
const USER_RULES: Record<string, FieldRule> = {
  name: { required: "Name is required", trim: true, maxlength: [100, "Name cannot exceed 100 characters"] },
  email: { required: "Email is required", trim: true, lowercase: true, match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"] },
  jobTitle: { trim: true, maxlength: [80, "Job title cannot exceed 80 characters"] },
  phone: { trim: true, maxlength: 40 },
  commissionRate: { min: [0, "Commission cannot be negative"], max: [100, "Commission cannot exceed 100%"] },
};

export interface TeamUserRow {
  id: string;
  name: string;
  email: string;
  image?: string;
  status: UserAccountStatus;
  isOwner: boolean;
  twoFactorEnabled: boolean;
  role: { id: string; name: string; slug: string } | null;
  /** Roles review 20: the roles carried beside the main one, by name. */
  extraRoles: Array<{ id: string; name: string; slug: string }>;
  jobTitle: string;
  /** N1: where the person's text notifications go (E.164; "" for none). */
  phone: string;
  /** G12: percent of net sales paid as commission; null for none. */
  commissionRate: number | null;
  /** Cashier dashboard audit R5: net sales to ring up a day, a week and a month; null for none. */
  salesTargets: SalesTargets;
  locationIds: string[];
  registerIds: string[];
  /** False until the person sets a password from their invitation. */
  hasPassword: boolean;
  /** A register PIN is set (its value never leaves the server). */
  hasPin: boolean;
  /** Roles review 14: when their access ends (ISO); null for no end. */
  accessEndsAt: string | null;
  /** Roles review 13: their role requires two-step verification and they have not set it up. */
  needsTwoFactor: boolean;
  createdAt: string;
}

export interface StaffNote {
  id: string;
  /** HRM P8: a note, praise, warning or review (warnings and reviews only for `hr.view_private`). */
  kind?: "note" | "warning" | "praise" | "review";
  rating?: number | null;
  body: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export interface TeamUserDetail extends TeamUserRow {
  notes: StaffNote[];
  /** Set while wrong PINs have locked the register PIN. */
  pinLockedUntil: string | null;
  /** What the person's roles grant together, main and extra, resolved (every key for the Owner). */
  permissions: string[];
  /** HRM: their HR file, for the "HR file" link; null without one. */
  employee: { id: string; code: string } | null;
  /** HRM: Settings → HR is switched on (the link shows, and the PIN card is for everyone, §4.3). */
  hrOn: boolean;
}

type StaffRole = { _id: string; name: string; slug: string; permissions?: string[] | null; requireTwoFactor?: boolean | null };

/**
 * The columns every staff read takes from `users`, its lists and its roles:
 * one row per account, with whether it has a password and a PIN (never the
 * PIN itself: only this boolean leaves the database).
 */
export function staffRowColumns() {
  return {
    _id: users.id,
    name: users.name,
    email: users.email,
    image: users.image,
    status: users.status,
    isOwner: users.isOwner,
    twoFactorEnabled: users.twoFactorEnabled,
    jobTitle: users.jobTitle,
    phone: users.phone,
    commissionRate: users.commissionRate,
    salesTargets: users.salesTargets,
    locationIds: userLocationIdsSql(),
    registerIds: userRegisterIdsSql(),
    createdAt: users.createdAt,
    role: userRoleSql<StaffRole>(["_id", "name", "slug", "permissions", "requireTwoFactor"]),
    // Roles review 20: the extra roles, by the same lookup.
    extraRoles: userExtraRolesSql<StaffRole>(["_id", "name", "slug", "permissions", "requireTwoFactor"]),
    hasPassword: userHasPasswordSql(),
    hasPin: sql<boolean>`(${users.posPinSetAt} is not null)`,
    accessEndsAt: users.accessEndsAt,
  };
}

export type StaffAggregateRow = {
  _id: string;
  name: string;
  email: string;
  image?: string | null;
  status?: UserAccountStatus | null;
  isOwner?: boolean | null;
  twoFactorEnabled?: boolean | null;
  jobTitle?: string | null;
  phone?: string | null;
  commissionRate?: number | null;
  salesTargets?: unknown;
  locationIds?: string[];
  registerIds?: string[];
  createdAt?: Date | null;
  role?: StaffRole | null;
  extraRoles?: StaffRole[];
  hasPassword?: boolean;
  hasPin?: boolean;
  accessEndsAt?: Date | null;
};

export function toTeamUserRow(user: StaffAggregateRow): TeamUserRow {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    image: user.image || undefined,
    status: user.status ?? USER_ACCOUNT_STATUS.ACTIVE,
    isOwner: user.isOwner === true,
    twoFactorEnabled: user.twoFactorEnabled === true,
    role: user.role ? { id: String(user.role._id), name: user.role.name, slug: user.role.slug } : null,
    extraRoles: (user.extraRoles ?? [])
      .map((role) => ({ id: String(role._id), name: role.name, slug: role.slug }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    jobTitle: user.jobTitle ?? "",
    phone: user.phone ?? "",
    commissionRate: typeof user.commissionRate === "number" ? user.commissionRate : null,
    salesTargets: normalizeSalesTargets(user.salesTargets),
    locationIds: (user.locationIds ?? []).map(String),
    registerIds: (user.registerIds ?? []).map(String),
    hasPassword: user.hasPassword === true,
    hasPin: user.hasPin === true,
    accessEndsAt: user.accessEndsAt ? new Date(user.accessEndsAt).toISOString() : null,
    // Roles review 20: required when any of their roles requires it.
    needsTwoFactor: user.isOwner !== true && anyRoleRequiresTwoFactor([user.role, ...(user.extraRoles ?? [])]) && user.twoFactorEnabled !== true,
    createdAt: (user.createdAt ?? new Date(0)).toISOString(),
  };
}

function staffId(id: string): string {
  if (!isValidId(id)) throw new NotFoundError("Staff member not found");
  return id;
}

/** One account as the staff screens read it, whoever asks (the caller applies visibility). */
async function readRow(id: string): Promise<(TeamUserRow & { permissions: string[] }) | null> {
  const [row] = await getDb().select(staffRowColumns()).from(users).where(eq(users.id, staffId(id))).limit(1);
  if (!row) return null;
  return {
    ...toTeamUserRow(row),
    permissions: resolvePermissions({ isOwner: row.isOwner === true, role: row.role ?? null, extraRoles: row.extraRoles ?? [] }),
  };
}

function factsOf(row: TeamUserRow & { permissions: string[] }): StaffMemberFacts {
  return {
    id: row.id,
    isOwner: row.isOwner,
    locationIds: row.locationIds,
    registerIds: row.registerIds,
    permissions: row.permissions,
  };
}

function enforce(decision: Decision): void {
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
}

/**
 * The member if the actor may see them; a 404 otherwise (an out-of-scope
 * member does not exist for a scoped manager).
 */
async function requireVisible(actor: StaffActor, id: string) {
  const row = await readRow(id);
  if (!row || !canManageMember(actor, factsOf(row))) throw new NotFoundError("Staff member not found");
  return row;
}

/** Writes need more than sight: the actor must hold every key the member holds. */
function enforceOutranks(actor: StaffActor, member: { permissions: readonly string[]; isOwner: boolean }) {
  if (member.isOwner) return; // F1's guards refuse every change to the Owner with their own words.
  if (keysBeyond(actor, member.permissions).length > 0) {
    throw new AuthorizationError("You can only change someone whose permissions you hold yourself");
  }
}

type RoleFacts = { id: string; slug: string; permissions: string[]; signInHours?: unknown; archived: boolean };

/** The roles named, each once; a missing one is refused. */
async function loadRoleFacts(ids: readonly string[]): Promise<Map<string, RoleFacts>> {
  const unique = [...new Set(ids)];
  if (unique.some((id) => !isValidId(id))) throw new ValidationError("That role does not exist");
  const rows = unique.length
    ? await getDb()
        .select({ _id: roles._id, slug: roles.slug, permissions: roles.permissions, signInHours: roles.signInHours, archivedAt: roles.archivedAt })
        .from(roles)
        .where(inArray(roles._id, unique))
    : [];
  const byId = new Map(
    rows.map((role) => [
      role._id,
      // A retired key reads as its successors (roles review 19), as the session reads it.
      { id: role._id, slug: role.slug, permissions: expandPermissionKeys(role.permissions), signInHours: role.signInHours ?? undefined, archived: Boolean(role.archivedAt) },
    ]),
  );
  if (unique.some((id) => !byId.has(id))) throw new ValidationError("That role does not exist");
  return byId;
}

/**
 * Roles review 20: the checks every role set given passes, main and extra
 * together. `given` are the roles new to the person (each must be live, and
 * the actor must hold every key of each); `all` the whole set after the
 * change, whose sign-in hours must meet somewhere in the week.
 */
function checkRoleSet(actor: StaffActor, given: readonly RoleFacts[], all: readonly RoleFacts[], extras: number) {
  if (extras > MAX_EXTRA_ROLES) throw new ValidationError(`At most ${MAX_EXTRA_ROLES} extra roles`);
  // Roles review 7: an archived role stays with whoever holds it, and goes to nobody new.
  if (given.some((role) => role.archived)) throw new ValidationError("That role is archived: it cannot be given to anyone new");
  enforce(decideRolesAssignment(actor, given));
  if (signInHoursNeverMeet(all.map((role) => role.signInHours))) {
    throw new ValidationError("These roles' sign-in hours never overlap, so this person could never sign in. Change the hours or the roles.");
  }
}

async function assertScopeAssignable(
  actor: StaffActor,
  next: { locationIds: string[]; registerIds: string[] },
): Promise<void> {
  enforce(decideScopeAssignment(actor, next));
  await assertLocationsInScope(actor.scope, next.locationIds);
  await assertRegistersInScope(actor.scope, next.registerIds, next.locationIds);
}

/** A staff member the actor may see, with their notes and PIN state. */
export async function getStaffMember(actor: StaffActor, id: string): Promise<TeamUserDetail> {
  const row = await requireVisible(actor, id);
  // Only the lock time: the PIN's hash never leaves the database.
  const [extra] = await getDb()
    .select({ lockedUntil: users.posPinLockedUntil, employeeId: employees._id, employeeCode: employees.code })
    .from(users)
    .leftJoin(employees, eq(employees.userId, users.id))
    .where(eq(users.id, staffId(id)))
    .limit(1);
  const lockedUntil = extra?.lockedUntil;
  // HRM P8: the notes are the HR file's, one store for both pages; newest first.
  const notes = await notesOfLogin(row.id, actor);
  return {
    ...row,
    notes: notes.map((note) => ({
      id: note.id,
      kind: note.kind,
      rating: note.rating,
      body: note.body,
      authorId: note.authorId,
      authorName: note.authorName,
      createdAt: note.createdAt,
    })),
    pinLockedUntil: lockedUntil && new Date(lockedUntil).getTime() > Date.now() ? new Date(lockedUntil).toISOString() : null,
    employee: extra?.employeeId && extra.employeeCode ? { id: extra.employeeId, code: extra.employeeCode } : null,
    hrOn: await hrOn(),
  };
}

export interface CreateStaffInput {
  name: string;
  email: string;
  roleId: string;
  /** Roles review 20: roles carried beside the main one. */
  extraRoleIds?: string[];
  jobTitle?: string;
  /** N1: the number text notifications go to; read in the business's country without a code. */
  phone?: string | null;
  locationIds?: string[];
  registerIds?: string[];
  /** A first password the creator hands over; absent, an invitation is emailed. */
  password?: string;
  /** HRM §4.2 "Give a login": the HR file without a login this login joins (checked by the route). */
  employeeId?: string;
}

async function emailTaken(email: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  return Boolean(row);
}

/**
 * A new staff account: with a first password the creator hands over, or
 * without one, for an emailed invitation to set it (the caller sends it with
 * `sendAccountAccessEmail`, F1's email core). The account exists before the
 * email goes, so a failed send is retried from the staff page.
 */
export async function createStaffMember(actor: StaffActor, input: CreateStaffInput): Promise<TeamUserRow> {
  // No branches named: the creator's default branch, never every branch (an
  // empty list is "every branch", given only when asked for in so many words).
  let locationIds = input.locationIds;
  if (locationIds === undefined) {
    const fallback = defaultBranchFor(actor.scope.locationIds, await listLocations(actor.scope, { includeInactive: false }));
    locationIds = fallback ? [fallback] : [];
  }
  const registerIds = input.registerIds ?? [];
  const extraRoleIds = normalizeExtraRoleIds(input.roleId, input.extraRoleIds);
  const roleFactsById = await loadRoleFacts([input.roleId, ...extraRoleIds]);
  const role = roleFactsById.get(input.roleId)!;
  const givenRoles = [...roleFactsById.values()];
  checkRoleSet(actor, givenRoles, givenRoles, extraRoleIds.length);
  await assertScopeAssignable(actor, { locationIds, registerIds });

  let passwordHash: string | null = null;
  const ctx = await getAuthContext();
  if (input.password) {
    const problem = checkPasswordPolicyDetailed(input.password, await getActivePasswordPolicy(), await passwordContextFor({ email: input.email, name: input.name }));
    if (problem) throw passwordProblemError(problem);
    if (DEMO_PASSWORDS.includes(input.password)) {
      throw new ValidationError("That is one of the published demo passwords. Choose another.");
    }
    passwordHash = await ctx.password.hash(input.password);
  } else if (!isEmailDeliveryConfigured(await getSettingsLean())) {
    throw new ValidationError("Email is not set up, so no invitation can be sent. Give a first password instead.");
  }
  if (await emailTaken(input.email)) {
    throw new ConflictError("An account with this email already exists");
  }

  const phone = (await normalizeStaffPhone(input.phone)) ?? undefined;
  const values: Record<string, unknown> = {
    id: newId(),
    name: input.name,
    email: input.email,
    emailVerified: true,
    roleId: role.id,
    isOwner: false,
    status: USER_ACCOUNT_STATUS.ACTIVE,
    jobTitle: input.jobTitle || undefined,
    phone,
    twoFactorEnabled: false,
  };
  applyFieldRules(values, USER_RULES, { requireAll: true });
  // With a claim on the role: one deleted meanwhile is refused here, never
  // left on a new account (G4, lib/access/roles.ts `deleteRole`).
  let userId: string;
  try {
    userId = await withTransaction("staff.create", async (tx) => {
      // Every role given, main and extra, is claimed in this one transaction.
      for (const given of givenRoles) await claimRoleForAssignment(given.id, tx);
      const [created] = await tx
        .insert(users)
        .values(values as typeof users.$inferInsert)
        .returning({ id: users.id });
      await setUserExtraRoles(tx, created!.id, extraRoleIds);
      await setUserLocations(tx, created!.id, locationIds!);
      await setUserRegisters(tx, created!.id, registerIds);
      // HRM P2: every login gets its HR file with it, HR switched on or not (lib/hr/employee-core.ts).
      const employeeId = await ensureEmployeeForUser(tx, { id: created!.id, name: input.name, phone, jobTitle: input.jobTitle }, { locationIds: locationIds!, employeeId: input.employeeId });
      // "Give a login": the file joined takes the login's name, phone and job title as typed on the form.
      if (input.employeeId && employeeId) {
        await writePersonFields(tx, { employeeId }, { name: values.name as string, phone: phone ?? null, jobTitle: (values.jobTitle as string | undefined) ?? null });
      }
      return created!.id;
    });
  } catch (error) {
    throw duplicateKeyError(error, "email") ?? error;
  }

  if (passwordHash) {
    try {
      await ctx.internalAdapter.linkAccount({
        userId,
        providerId: "credential",
        accountId: userId,
        password: passwordHash,
      });
    } catch (error) {
      // A user row without a credential could never sign in; remove it rather
      // than leave a ghost on the Team page (or its HR file in HR).
      await getDb().delete(employees).where(eq(employees.userId, userId)).catch(() => undefined);
      await getDb().delete(users).where(eq(users.id, userId)).catch(() => undefined);
      throw error;
    }
  }

  const created = await readRow(userId);
  if (!created) throw new NotFoundError("The new account could not be read back");
  return created;
}

export interface UpdateStaffInput {
  name?: string;
  jobTitle?: string;
  /** N1: null or "" clears it. */
  phone?: string | null;
  /** G12: null clears it. */
  commissionRate?: number | null;
  /** HRM P28 a: the day the commission rate starts (default today); a past day needs `confirmBackdated`. */
  commissionFrom?: string;
  confirmBackdated?: boolean;
  /** Cashier dashboard audit R5: only the periods given change; null clears one. */
  salesTargets?: Partial<SalesTargets>;
  roleId?: string;
  /** Roles review 20: the whole list of extra roles; [] takes them all off. */
  extraRoleIds?: string[];
  status?: UserAccountStatus;
  locationIds?: string[];
  registerIds?: string[];
}

/**
 * Edits a staff member through every guard. A suspension ends their sessions
 * at once; a role or branch change applies on their next request (the
 * session re-reads both every time).
 */
export async function updateStaffMember(
  actor: StaffActor,
  id: string,
  input: UpdateStaffInput,
): Promise<{ before: TeamUserRow; after: TeamUserRow; commission: CommissionRateResult | null }> {
  const before = await requireVisible(actor, id);
  const ctx = await loadTeamChangeContext({ actorUserId: actor.id, targetUserId: id });
  if (!ctx) throw new NotFoundError("Staff member not found");

  // The Owner is untouchable (F1's rule 1): their record is theirs to edit.
  if (before.isOwner && actor.id !== id) throw new AuthorizationError("The owner's account is changed by the owner");

  // Roles review 19: the status takes staff.suspend, anything else staff.edit.
  const fields = Object.keys(input).filter((field) => {
    const value = input[field as keyof UpdateStaffInput];
    if (value === undefined) return false;
    return field === "status" ? value !== before.status : true;
  });
  enforce(decideStaffEditKeys(actor, fields));

  const set: Record<string, unknown> = {};
  // HRM P2: name, phone and job title are the HR file's too, written by writePersonFields below.
  const person: PersonFields = {};
  if (input.name !== undefined) person.name = input.name;
  if (input.jobTitle !== undefined) person.jobTitle = input.jobTitle;
  if (input.phone !== undefined) {
    const phone = await normalizeStaffPhone(input.phone);
    person.phone = phone ?? null;
  }
  // HRM P28 a: a rate goes into the dated history (setCommissionRate, which
  // also writes today's rate on the login); a dated one is written even when
  // it matches today's rate.
  let commissionChange: { rate: number | null; effectiveFrom?: string; confirmBackdated?: boolean } | null = null;
  if (input.commissionRate !== undefined && (input.commissionRate !== before.commissionRate || input.commissionFrom !== undefined)) {
    // Pay is set by someone else (or the owner): nobody raises their own commission.
    if (actor.id === id && !actor.isOwner) throw new AuthorizationError("You cannot change your own commission");
    commissionChange = { rate: input.commissionRate, effectiveFrom: input.commissionFrom, confirmBackdated: input.confirmBackdated };
  }
  // The periods to write (a number) or remove (null), applied to the stored targets as they stand.
  const targetChanges: Partial<Record<(typeof SALES_TARGET_PERIODS)[number], number | null>> = {};
  if (input.salesTargets !== undefined) {
    const changed = SALES_TARGET_PERIODS.filter((period) => input.salesTargets![period] !== undefined && input.salesTargets![period] !== before.salesTargets[period]);
    // Like commission: a target is set by a manager (or the owner), not by the person it measures.
    if (changed.length > 0 && actor.id === id && !actor.isOwner) throw new AuthorizationError("You cannot change your own sales targets");
    for (const period of changed) {
      const target = input.salesTargets[period];
      targetChanges[period] = target === null || target === undefined ? null : Math.round(target * 100) / 100;
    }
  }

  // Any change to someone else needs the actor to outrank them: their access,
  // and also their name and number (their text alerts go to that number;
  // RV-REL-E).
  if (!before.isOwner && actor.id !== id) enforceOutranks(actor, before);

  // Roles review 20: the main role and the extra roles change as one set.
  let claimRoles: string[] = [];
  let nextExtras: string[] | null = null;
  if (input.roleId !== undefined || input.extraRoleIds !== undefined) {
    const current = { main: before.role?.id ?? null, extras: before.extraRoles.map((role) => role.id) };
    const main = input.roleId ?? current.main;
    const next = {
      main,
      extras: normalizeExtraRoleIds(main, input.extraRoleIds ?? current.extras),
    };
    if (!sameRoleSet(current, next)) {
      enforce(decideRoleSetChange(ctx, current, next));
      if (!next.main) throw new ValidationError("Pick a main role");
      const held = new Set([current.main, ...current.extras].filter(Boolean) as string[]);
      const all = [next.main, ...next.extras];
      const facts = await loadRoleFacts(all);
      checkRoleSet(
        actor,
        all.filter((roleId) => !held.has(roleId)).map((roleId) => facts.get(roleId)!),
        all.map((roleId) => facts.get(roleId)!),
        next.extras.length,
      );
      if (next.main !== current.main) set.roleId = next.main;
      nextExtras = next.extras;
      claimRoles = all;
    }
  }

  if (input.status !== undefined && input.status !== before.status) {
    enforce(decideStatusChange(ctx, input.status));
    set.status = input.status;
  }

  let nextScope: { locationIds: string[]; registerIds: string[] } | null = null;
  if (input.locationIds !== undefined || input.registerIds !== undefined) {
    if (before.isOwner) throw new AuthorizationError("The owner works at every branch");
    if (actor.id === id && !actor.isOwner) throw new AuthorizationError("You cannot change your own branches");
    nextScope = {
      locationIds: input.locationIds ?? before.locationIds,
      registerIds: input.registerIds ?? before.registerIds,
    };
    await assertScopeAssignable(actor, nextScope);
  }

  applyFieldRules(set, USER_RULES);
  applyFieldRules(person as Record<string, unknown>, USER_RULES);
  for (const [period, value] of Object.entries(targetChanges)) {
    if (typeof value === "number" && value < 0) {
      throw new ValidationError({ [`salesTargets.${period}`]: [`Path \`${period}\` (${value}) is less than minimum allowed value (0).`] });
    }
  }
  const writes =
    Object.keys(set).length > 0 ||
    Object.keys(person).length > 0 ||
    Object.keys(targetChanges).length > 0 ||
    nextExtras !== null ||
    nextScope !== null ||
    commissionChange !== null;
  let commission: CommissionRateResult | null = null;
  if (writes) {
    await withTransaction(claimRoles.length > 0 ? "staff.role_change" : "staff.update", async (tx) => {
      // Every role of the new set goes on with a claim on it, in one
      // transaction, as on a new account (G4).
      for (const roleId of claimRoles) await claimRoleForAssignment(roleId, tx);
      const update: Record<string, unknown> = { ...set };
      if (Object.keys(targetChanges).length > 0) update.salesTargets = salesTargetsAfter(targetChanges);
      if (Object.keys(update).length > 0) {
        await tx.update(users).set(update as Partial<typeof users.$inferInsert>).where(eq(users.id, id));
      } else if (Object.keys(person).length === 0) {
        await touchUser(tx, id);
      }
      await writePersonFields(tx, { userId: id }, person);
      if (nextExtras !== null) await setUserExtraRoles(tx, id, nextExtras);
      if (nextScope) {
        await setUserLocations(tx, id, nextScope.locationIds);
        await setUserRegisters(tx, id, nextScope.registerIds);
      }
      if (commissionChange) {
        commission = await setCommissionRate(tx, { userId: before.id, ...commissionChange, by: { userId: actor.id, name: null } });
      }
    });
  }
  if (set.status === USER_ACCOUNT_STATUS.SUSPENDED) await revokeAllSessions(id);

  const after = (await readRow(id)) ?? before;
  return { before, after, commission };
}

/**
 * The stored targets with each period written or removed, as MongoDB's
 * `$set`/`$unset` of `salesTargets.<period>` did, in one statement.
 */
function salesTargetsAfter(changes: Partial<Record<string, number | null>>) {
  const set = Object.fromEntries(Object.entries(changes).filter(([, value]) => typeof value === "number"));
  const removed = Object.entries(changes)
    .filter(([, value]) => value === null)
    .map(([period]) => period);
  let expression = sql`(coalesce(${users.salesTargets}, '{}'::jsonb) || ${JSON.stringify(set)}::jsonb)`;
  for (const period of removed) expression = sql`(${expression} - ${period}::text)`;
  return expression;
}

/** A list changed: the account's `updatedAt` moves, as the document's did. */
async function touchUser(executor: Executor, id: string): Promise<void> {
  await executor.update(users).set({ updatedAt: new Date() }).where(eq(users.id, id));
}

/**
 * Removes an account and everything Better Auth holds for it; never the Owner,
 * never yourself, and never someone with records in their name: sales, drawers,
 * stock moves, the books and the activity log read a person's name from their
 * account, so such an account is suspended instead and what they did keeps
 * their name (Q1, the owner's decision). 409 STAFF_HAS_RECORDS.
 *
 * The account is suspended before the look for records: from then on the
 * session read and the till refuse every request of theirs, so nothing new
 * lands in their name between the look and the delete (G1). When records turn
 * up, or the look itself fails, their status goes back to what it was; a
 * failure after that leaves them suspended, never half removed and signed in.
 */
export async function removeStaffMember(actor: StaffActor, id: string): Promise<TeamUserRow> {
  const target = await requireVisible(actor, id);
  const ctx = await loadTeamChangeContext({ actorUserId: actor.id, targetUserId: id });
  if (!ctx) throw new NotFoundError("Staff member not found");
  enforce(decideRemoval(ctx));
  enforceOutranks(actor, target);

  const previous = await withTransaction("staff.remove_suspend", async (tx) => {
    const [row] = await tx.select({ status: users.status }).from(users).where(eq(users.id, id)).for("update");
    if (!row) return null;
    await tx.update(users).set({ status: USER_ACCOUNT_STATUS.SUSPENDED }).where(eq(users.id, id));
    return row;
  });
  if (!previous) throw new NotFoundError("Staff member not found");
  const restore = async () => {
    if (previous.status === USER_ACCOUNT_STATUS.SUSPENDED) return;
    await getDb()
      .update(users)
      .set({ status: previous.status ?? USER_ACCOUNT_STATUS.ACTIVE })
      .where(and(eq(users.id, id), eq(users.status, USER_ACCOUNT_STATUS.SUSPENDED)));
  };

  let records: string[];
  try {
    records = await staffRecords(id);
  } catch (error) {
    await restore();
    throw error;
  }
  if (records.length > 0) {
    await restore();
    const error = new ApiError(
      "They have sales, drawers or other records in their name: suspend the account instead, so those records keep their name",
      409,
      "STAFF_HAS_RECORDS",
    );
    error.details = { records };
    throw error;
  }
  await deleteUserAuthRecords(id);
  await getDb().delete(users).where(eq(users.id, id));
  return target;
}

/**
 * Adds a dated note signed by the actor. Notes are never edited or removed.
 * HRM P8: kept on the person's HR file (`employee_notes`), the one store the
 * HR file's Notes tab reads too; no cap on how many.
 */
export async function addStaffNote(
  actor: StaffActor & { name: string },
  id: string,
  body: string,
): Promise<StaffNote[]> {
  const member = await requireVisible(actor, id);
  const text = body.trim();
  if (!text) throw new ValidationError("A note cannot be empty");
  if (text.length > 2000) throw new ValidationError("A note is at most 2000 characters");
  await addNoteToLogin({ id: member.id, name: member.name, phone: member.phone, jobTitle: member.jobTitle }, { id: actor.id, name: actor.name }, text);
  return (await getStaffMember(actor, id)).notes;
}

/** The person's own name, from their profile. */
export async function updateOwnName(userId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new ValidationError("Name is required");
  const set: Record<string, unknown> = { name: trimmed };
  applyFieldRules(set, USER_RULES);
  // HRM P2: the HR file's name changes with it.
  await withTransaction("staff.own_name", (tx) => writePersonFields(tx, { userId }, { name: set.name as string }));
}

/**
 * N1: a staff phone for text notifications, as E.164 — read in the business's
 * country when typed without a code. Blank is none (null); one that is not a
 * number is refused. Shared by the staff form and the person's own profile.
 */
export async function normalizeStaffPhone(raw: string | null | undefined): Promise<string | null> {
  if (!raw?.trim()) return null;
  const defaultCountry = partyDefaultsFrom(await getSettingsLean()).defaultCountry ?? undefined;
  const phone = normalizePhoneNumber(raw, { defaultCountry });
  if (!phone) throw new ValidationError({ phone: ["Enter a phone number with its country code, e.g. +8801712345678"] });
  return phone;
}

/** N1: the person's own number for text notifications (the profile's card); null clears it. */
export async function updateOwnPhone(userId: string, phone: string | null): Promise<string | null> {
  const value = await normalizeStaffPhone(phone);
  // HRM P2: the HR file's phone changes with it.
  await withTransaction("staff.own_phone", (tx) => writePersonFields(tx, { userId }, { phone: value }));
  return value;
}

/**
 * A new password for a colleague, given by someone who holds every key they
 * hold: the way back in when the store has no email, or the person never
 * reads theirs. Every session of theirs ends, every emailed link stops
 * working, a sign-in lockout is lifted, and they get the "your password was
 * changed" email when there is one to send.
 *
 * `resetTwoFactor` also removes their two-step secret and backup codes, for
 * someone who lost the phone too; a role that requires two-step sends them
 * to set it up again on their next sign-in.
 */
export async function setStaffPassword(
  actor: StaffActor,
  id: string,
  input: { password: string; resetTwoFactor?: boolean },
): Promise<{ member: TeamUserRow; twoFactorReset: boolean }> {
  const member = await requireVisible(actor, id);
  enforce(decidePasswordForMember(actor, factsOf(member)));
  if (member.status === USER_ACCOUNT_STATUS.SUSPENDED) {
    throw new ValidationError("A suspended account cannot sign in. Reactivate it first.");
  }
  const problem = checkPasswordPolicyDetailed(
    input.password,
    await getActivePasswordPolicy(),
    await passwordContextFor({ email: member.email, name: member.name }),
  );
  if (problem) throw passwordProblemError(problem);
  if (DEMO_PASSWORDS.includes(input.password)) {
    throw new ValidationError("That is one of the published demo passwords. Choose another.");
  }

  // Also spends every emailed reset or invitation link of theirs.
  await upsertCredentialPassword(id, input.password);

  const twoFactorReset = Boolean(input.resetTwoFactor && member.twoFactorEnabled);
  if (twoFactorReset) {
    const ctx = await getAuthContext();
    await ctx.adapter.deleteMany({ model: "twoFactor", where: [{ field: "userId", value: id }] });
    await getDb().update(users).set({ twoFactorEnabled: false }).where(eq(users.id, id));
  }

  await revokeAllSessions(id);
  await clearLockoutsForEmail(member.email).catch(() => 0);
  notifyPasswordChanged({ userId: id, kind: "admin" });
  return { member, twoFactorReset };
}

/** For a route that takes a member id: the member if the actor may see them. */
export async function requireStaffMember(actor: StaffActor, id: string) {
  return requireVisible(actor, id);
}
