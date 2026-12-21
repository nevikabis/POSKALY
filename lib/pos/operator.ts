import "server-only";

import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { permissionsAtBranch, tillPermissionsOf } from "@/lib/access/branch-roles";
import { hasPermission, resolvePermissions } from "@/lib/access/permissions";
import { canAccessLocation, canAccessRegister, scopeOf } from "@/lib/access/scope";
import { decidePinForMember, type StaffActor } from "@/lib/access/staff-rules";
import { requireStaffMember } from "@/lib/access/team-users";
import {
  posPinOf,
  signInExtensionOf,
  userBranchRolesSql,
  userExtraRolesSql,
  userLocationIdsSql,
  userRegisterIdsSql,
  userRoleSql,
} from "@/lib/access/user-records";
import { needsTwoFactorSetup } from "@/lib/auth/access-gates";
import { gateFactsOf, refusalFor } from "@/lib/auth/access-gates-server";
import { storedId } from "@/lib/catalog/db-helpers";
import { hrOn } from "@/lib/hr/hr-switch";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { registers, roles, users } from "@/lib/pg/schema";

/**
 * Cashier switching at the till (main-app's F7, D-E14), on the ERP's users.
 *
 * The register stays signed in as whoever opened it; a colleague takes over
 * by choosing their name and typing their register PIN. From then on the
 * till's sales, returns, refunds and drawer movements are theirs — stamped
 * with their id and allowed by THEIR permissions and branches — until they
 * switch back, the till locks, or the switch runs out (12 hours).
 *
 * The switch is a short-lived token signed with a key derived from the auth
 * secret, bound to the signed-in account, carried in a strict httpOnly
 * cookie so every POS route reads it without the till sending it. A token
 * from another account's session, a stale one, or one naming someone who has
 * since lost the till (suspended, `pos.access` taken away) is ignored: the
 * session user stands.
 *
 * A PIN is set by its owner from their profile or the till, or for someone
 * else by a manager who outranks them (lib/access/staff-rules.ts). Five wrong
 * tries lock it for five minutes (`checkPinAttempt`, which HR's time clock
 * shares: docs/HRM_PLAN.md P9). Switching needs the server: offline, the
 * till keeps its last operator. A PIN is never logged, audited or returned:
 * it lives in the `pos_pin_*` columns of `users` (lib/pg/schema/identity.ts),
 * which only this module reads, and only by name.
 */

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const POS_OPERATOR_COOKIE = "pos_operator";
/** How long one switch lasts: a shift. */
export const POS_OPERATOR_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_FAILED_PIN_ATTEMPTS = 5;
export const PIN_LOCK_MS = 5 * 60 * 1000;

const PIN_PATTERN = /^\d{4,8}$/;

/** The person working the till, as every POS write route stamps and checks it. */
export interface PosOperator {
  id: string;
  name: string;
  email: string;
  isOwner: boolean;
  roleSlug: string | null;
  /** Their own permissions: a switched-in cashier sells with their rights, not the session's. */
  permissions: string[];
  locationIds: string[];
  registerIds: string[];
  /** A colleague switched in over the signed-in account. */
  switched: boolean;
  /**
   * G6: the till rights of their role at each branch that has its own
   * (`User.branchRoles`); absent or empty: the main role's everywhere.
   */
  branchTill?: Record<string, string[]>;
  /** G6: the main role's rights, kept when `permissions` is narrowed to a branch at the till. */
  mainPermissions?: string[];
}

/** What `resolvePosOperator` needs of the session's user (AuthUser has it all). */
export interface SessionUserLike {
  id: string;
  name?: string | null;
  email?: string | null;
  isOwner?: boolean | null;
  roleSlug?: string | null;
  permissions: readonly string[];
  locationIds?: readonly string[] | null;
  registerIds?: readonly string[] | null;
  /** G6: the session's till role per branch (AuthUser.branchRoles). */
  branchRoles?: ReadonlyArray<{ locationId: string; roleId: string }> | null;
}

export function posPinProblem(pin: string): string | null {
  if (!PIN_PATTERN.test(pin)) return "A PIN is 4 to 8 digits";
  if (/^(\d)\1+$/.test(pin)) return "Choose a PIN that is not one digit repeated";
  if ("0123456789".includes(pin) || "9876543210".includes(pin)) return "Choose a PIN that is not a run of digits";
  return null;
}

async function hashPin(pin: string, salt: Buffer): Promise<string> {
  return (await scrypt(pin, salt, 32)).toString("hex");
}

/**
 * A new PIN's scrypt hash and salt, once it meets the rules (`posPinProblem`).
 * The register PIN and an HR file's clock PIN (lib/hr/clock-pin.ts) are both
 * sealed by this; the PIN itself is never kept.
 */
export async function sealPin(pin: string): Promise<{ hash: string; salt: string }> {
  const problem = posPinProblem(pin);
  if (problem) throw new ValidationError(problem);
  const salt = randomBytes(16);
  return { hash: await hashPin(pin, salt), salt: salt.toString("hex") };
}

/** The register PIN's five columns on `users`. */
type PinColumns = Pick<
  typeof users.$inferInsert,
  "posPinHash" | "posPinSalt" | "posPinSetAt" | "posPinFailedAttempts" | "posPinLockedUntil"
>;

async function freshPin(pin: string, now: Date): Promise<PinColumns> {
  const sealed = await sealPin(pin);
  return {
    posPinHash: sealed.hash,
    posPinSalt: sealed.salt,
    posPinSetAt: now,
    posPinFailedAttempts: 0,
    posPinLockedUntil: null,
  };
}

/** A stored PIN as a check reads it, from whichever row holds it. */
export interface StoredPin {
  hash: string;
  salt: string;
  failedAttempts: number;
  lockedUntil: Date | null;
}

/**
 * The four statements a PIN check makes on the row that holds the PIN: the
 * register PIN on `users` (`userPinRecord`) or an HR file's own clock PIN on
 * `employees` (lib/hr/clock-pin.ts). Both lock the same way, so the time
 * clock's keypad is no better place to guess a PIN than the till's
 * (docs/HRM_PLAN.md P9).
 */
export interface PinRecord {
  /** One attempt taken, while a PIN is set, under the limit and not locked at `now`: the PIN after it, or null. */
  claimAttempt(now: Date): Promise<StoredPin | null>;
  /** The PIN as it stands, or null without one. */
  read(): Promise<StoredPin | null>;
  /** Locks the PIN read as `hash` until `until`; with `exhaustedAt`, only while every attempt is used and no lock stands then. */
  lock(hash: string, until: Date, exhaustedAt?: Date): Promise<void>;
  /** A right PIN: the attempts given back and the lock lifted. */
  reset(hash: string): Promise<void>;
}

/** What a PIN check found: right, wrong, locked by wrong tries, or no PIN at all. */
export type PinCheck = "ok" | "wrong" | "locked" | "none";

/**
 * Checks a PIN against a record (the register PIN's rules, the till's and
 * the time clock's alike). Each guess claims one of the PIN's attempts BEFORE
 * it is checked, in one conditional update: a burst of concurrent guesses
 * cannot all slip in under a counter they read before any of them wrote (Q1:
 * the old read-then-set let the rate limit's 100 guesses per quarter hour
 * through in one go). A right PIN gives the claimed attempts back; the fifth
 * wrong one locks the PIN for five minutes.
 */
export async function checkPinAttempt(record: PinRecord, pin: string, now: Date): Promise<PinCheck> {
  const claimed = await record.claimAttempt(now);
  if (!claimed) {
    const current = await record.read();
    if (!current) return "none";
    if (!current.lockedUntil || new Date(current.lockedUntil).getTime() <= now.getTime()) {
      // Every attempt is claimed and no lock stands (the guesses are still in
      // flight, or one died before it could lock): lock now, never for ever.
      await record.lock(current.hash, new Date(now.getTime() + PIN_LOCK_MS), now);
    }
    return "locked";
  }
  const given = Buffer.from(await hashPin(String(pin || ""), Buffer.from(claimed.salt, "hex")), "hex");
  const stored = Buffer.from(claimed.hash, "hex");
  const matches = given.length === stored.length && timingSafeEqual(given, stored);
  if (!matches) {
    if (Number(claimed.failedAttempts || 0) >= MAX_FAILED_PIN_ATTEMPTS) {
      await record.lock(claimed.hash, new Date(now.getTime() + PIN_LOCK_MS));
    }
    return "wrong";
  }
  await record.reset(claimed.hash);
  return "ok";
}

/** No PIN: all five columns back to empty (hash, salt and setAt go together, a CHECK holds it). */
const NO_PIN: PinColumns = { posPinHash: null, posPinSalt: null, posPinSetAt: null, posPinFailedAttempts: 0, posPinLockedUntil: null };

/** The PIN columns a check reads; never selected for anything shown. */
const PIN_COLUMNS = {
  posPinHash: users.posPinHash,
  posPinSalt: users.posPinSalt,
  posPinSetAt: users.posPinSetAt,
  posPinFailedAttempts: users.posPinFailedAttempts,
  posPinLockedUntil: users.posPinLockedUntil,
};

/** The account by id, as stored (MongoDB matched an id in either case). */
function userIs(userId: string): SQL {
  return eq(users.id, storedId(userId));
}

/** The register PIN of one account, as `checkPinAttempt` reads and writes it. */
export function userPinRecord(userId: string): PinRecord {
  const unlockedAt = (now: Date) => or(isNull(users.posPinLockedUntil), lte(users.posPinLockedUntil, now));
  const storedPinOf = (row: Parameters<typeof posPinOf>[0] | undefined): StoredPin | null => (row ? (posPinOf(row) ?? null) : null);
  return {
    async claimAttempt(now) {
      const [row] = await getDb()
        .update(users)
        .set({ posPinFailedAttempts: sql`${users.posPinFailedAttempts} + 1` })
        .where(and(userIs(userId), isNotNull(users.posPinHash), lt(users.posPinFailedAttempts, MAX_FAILED_PIN_ATTEMPTS), unlockedAt(now)))
        .returning(PIN_COLUMNS);
      return storedPinOf(row);
    },
    async read() {
      const [row] = await getDb().select(PIN_COLUMNS).from(users).where(userIs(userId)).limit(1);
      return storedPinOf(row);
    },
    async lock(hash, until, exhaustedAt) {
      await getDb()
        .update(users)
        .set({ posPinFailedAttempts: 0, posPinLockedUntil: until })
        .where(
          exhaustedAt
            ? and(userIs(userId), eq(users.posPinHash, hash), gte(users.posPinFailedAttempts, MAX_FAILED_PIN_ATTEMPTS), unlockedAt(exhaustedAt))
            : and(userIs(userId), eq(users.posPinHash, hash)),
        );
    },
    async reset(hash) {
      await getDb()
        .update(users)
        .set({ posPinFailedAttempts: 0, posPinLockedUntil: null })
        .where(and(userIs(userId), eq(users.posPinHash, hash)));
    },
  };
}

/** Set (or replace) the signed-in person's own register PIN. */
export async function setOwnPosPin(user: SessionUserLike, pin: string, now = new Date()): Promise<void> {
  // Only someone who may stand at a till has a use for a PIN.
  if (!user.isOwner && !hasPermission(user.permissions, "pos.access")) {
    throw new AuthorizationError("Only someone who works the POS can set a register PIN");
  }
  await getDb().update(users).set(await freshPin(pin, now)).where(userIs(user.id));
}

/**
 * HR's time clock (docs/HRM_PLAN.md P9): while HR is on, anyone with an HR
 * file clocks in with this same PIN, so someone who does not work the till
 * sets it too. The caller (lib/hr/clock-pin.ts) checks HR is on and the file
 * exists.
 */
export async function setOwnClockPin(userId: string, pin: string, now = new Date()): Promise<void> {
  await getDb().update(users).set(await freshPin(pin, now)).where(userIs(userId));
}

/**
 * Set a colleague's PIN from their staff page: only for someone who works
 * the till (or anyone, while HR is on: the time clock takes the same PIN,
 * P9), whom the actor may see and outranks, never the Owner.
 */
export async function setPosPinFor(actor: StaffActor, memberId: string, pin: string, now = new Date()) {
  const member = await requireStaffMember(actor, memberId);
  const decision = decidePinForMember(actor, member, "set");
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
  if (!hasPermission(member.permissions, "pos.access") && !(await hrOn())) {
    throw new ValidationError("This person's role does not work the POS, so a PIN would do nothing");
  }
  await getDb().update(users).set(await freshPin(pin, now)).where(userIs(member.id));
  return member;
}

/** Clear a colleague's PIN (a forgotten one, someone leaving the till). */
export async function clearPosPinFor(actor: StaffActor, memberId: string) {
  const member = await requireStaffMember(actor, memberId);
  const decision = decidePinForMember(actor, member, "clear");
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
  await getDb().update(users).set(NO_PIN).where(userIs(member.id));
  return member;
}

export async function hasPosPin(userId: string): Promise<boolean> {
  if (!isValidId(userId)) return false;
  const [row] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(userIs(userId), isNotNull(users.posPinHash)))
    .limit(1);
  return Boolean(row);
}

type OperatorRole = {
  slug?: string | null;
  permissions?: string[] | null;
  signInHours?: unknown;
  requireTwoFactor?: boolean | null;
  // HRM P36: sign-in bound to the roster stops the PIN switch too.
  signInByRoster?: boolean;
  signInRosterMarginMinutes?: number;
};

type OperatorRow = {
  _id: string;
  name: string;
  email: string;
  isOwner?: boolean;
  status?: string;
  locationIds?: string[];
  registerIds?: string[];
  branchRoles?: Array<{ locationId: string; roleId: string }>;
  role?: OperatorRole | null;
  /** Roles review 20: the roles carried beside the main one. */
  extraRoles?: OperatorRole[];
  accessEndsAt?: Date | null;
  signInExtension?: { until?: Date } | null;
  twoFactorEnabled?: boolean;
};

function toOperator(row: OperatorRow, switched: boolean): PosOperator {
  const isOwner = row.isOwner === true;
  return {
    id: String(row._id),
    name: row.name,
    email: row.email,
    isOwner,
    roleSlug: row.role?.slug ?? null,
    permissions: resolvePermissions({ isOwner, role: row.role ?? null, extraRoles: row.extraRoles ?? [] }),
    locationIds: (row.locationIds ?? []).map(String),
    registerIds: (row.registerIds ?? []).map(String),
    switched,
  };
}

/** Where a register stands, for the scope check of who may work it. */
async function registerPlace(registerId: string | null | undefined): Promise<{ registerId: string; locationId: string } | null> {
  if (!registerId || !isValidId(registerId)) return null;
  const [register] = await getDb()
    .select({ locationId: registers.locationId })
    .from(registers)
    .where(eq(registers._id, storedId(registerId)))
    .limit(1);
  return register ? { registerId, locationId: register.locationId } : null;
}

/**
 * G6: an operator's rights at one branch's till: the main role's, with the
 * till ones from the branch's own role when it has one. The Owner keeps all.
 */
export function operatorPermissionsAt(
  operator: Pick<PosOperator, "isOwner" | "permissions" | "branchTill" | "mainPermissions">,
  locationId: string,
): string[] {
  const main = operator.mainPermissions ?? operator.permissions;
  if (operator.isOwner) return [...main];
  return permissionsAtBranch(main, operator.branchTill?.[String(locationId)]);
}

/** Whether an operator may work a register: its branch and the register itself in their scope, and the till right there (G6). */
export function operatorMayWork(
  operator: Pick<PosOperator, "isOwner" | "locationIds" | "registerIds"> & Partial<Pick<PosOperator, "permissions" | "branchTill" | "mainPermissions">>,
  place: { locationId: string; registerId: string },
): boolean {
  const scope = scopeOf({
    isOwner: operator.isOwner,
    locationIds: operator.locationIds,
    registerIds: operator.registerIds,
  });
  if (!canAccessLocation(scope, place.locationId) || !canAccessRegister(scope, place.registerId)) return false;
  // A branch whose till role does not open the till: they do not work it there.
  if (!operator.isOwner && operator.permissions && operator.branchTill?.[String(place.locationId)]) {
    return hasPermission(operatorPermissionsAt(operator as PosOperator, place.locationId), "pos.access");
  }
  return true;
}

/**
 * A write route's check that the person working the till may work this
 * register. From here on the operator acts with that branch's till rights
 * (G6): `permissions` is narrowed in place, from the main role's each time,
 * so every check after this one reads the branch's.
 */
export function assertOperatorAt(operator: PosOperator, place: { locationId: string; registerId: string }): void {
  if (!operatorMayWork(operator, place)) {
    throw new AuthorizationError(`${operator.name || "This cashier"} does not work at this register`);
  }
  if (operator.branchTill && Object.keys(operator.branchTill).length > 0) {
    operator.mainPermissions ??= [...operator.permissions];
    operator.permissions = operatorPermissionsAt(operator, place.locationId);
  }
}

/** G6: the till role of each branch that has its own, for one account (empty: none). */
async function loadBranchTill(entries: ReadonlyArray<{ locationId: unknown; roleId: unknown }>): Promise<Record<string, string[]>> {
  if (entries.length === 0) return {};
  const rows = await getDb()
    .select({ _id: roles._id, permissions: roles.permissions })
    .from(roles)
    .where(inArray(roles._id, [...new Set(entries.map((entry) => storedId(String(entry.roleId))))]));
  const byRole = new Map(rows.map((role) => [role._id, tillPermissionsOf(role.permissions ?? [])]));
  // A role deleted meanwhile cannot be (deleteRole counts these), but never fall back to more rights: none.
  return Object.fromEntries(entries.map((entry) => [String(entry.locationId), byRole.get(String(entry.roleId)) ?? []]));
}

/**
 * The operator with their branch till roles loaded (G6), from the entries the
 * session or the operator's own row already read: no read at all for the
 * common case of none. The Owner has none.
 */
async function withBranchTill(
  operator: PosOperator,
  entries: ReadonlyArray<{ locationId: unknown; roleId: unknown }> | null | undefined,
): Promise<PosOperator> {
  if (operator.isOwner || !entries || entries.length === 0) return operator;
  const branchTill = await loadBranchTill(entries);
  return Object.keys(branchTill).length > 0 ? { ...operator, branchTill, mainPermissions: [...operator.permissions] } : operator;
}

/** Someone who may work a till now: active, holding `pos.access`. Null otherwise. */
async function loadTillOperator(userId: string): Promise<PosOperator | null> {
  if (!isValidId(userId)) return null;
  // One round trip: the account, its lists and its roles (never its PIN).
  const [found] = await getDb()
    .select({
      _id: users.id,
      name: users.name,
      email: users.email,
      isOwner: users.isOwner,
      status: users.status,
      locationIds: userLocationIdsSql(),
      registerIds: userRegisterIdsSql(),
      branchRoles: userBranchRolesSql(),
      accessEndsAt: users.accessEndsAt,
      signInExtensionUntil: users.signInExtensionUntil,
      signInExtensionGrantedById: users.signInExtensionGrantedById,
      signInExtensionGrantedByName: users.signInExtensionGrantedByName,
      signInExtensionGrantedAt: users.signInExtensionGrantedAt,
      twoFactorEnabled: users.twoFactorEnabled,
      role: userRoleSql<OperatorRole>(["slug", "permissions", "signInHours", "requireTwoFactor", "signInByRoster", "signInRosterMarginMinutes"]),
      extraRoles: userExtraRolesSql<OperatorRole>(["permissions", "signInHours", "requireTwoFactor", "signInByRoster", "signInRosterMarginMinutes"]),
    })
    .from(users)
    .where(userIs(userId))
    .limit(1);
  if (!found) return null;
  const row: OperatorRow = { ...found, signInExtension: signInExtensionOf(found) };
  if (row.status && row.status !== USER_ACCOUNT_STATUS.ACTIVE) return null;
  // Roles review 12–14: whoever may not be signed in now (access ended, outside
  // their role's hours, two-step still to set up) is not switched to at the till either.
  const facts = gateFactsOf(row);
  if (needsTwoFactorSetup(facts) || (await refusalFor(facts))) return null;
  const operator = await withBranchTill(toOperator(row, false), row.branchRoles);
  // The till right in the main role, or in a branch's till role (G6): where they may use it is checked at the register.
  const opensSomeTill = hasPermission(operator.permissions, "pos.access") || Object.values(operator.branchTill ?? {}).some((keys) => keys.includes("pos.access"));
  return operator.isOwner || opensSomeTill ? operator : null;
}

/**
 * T1's seam for an offline replay: the account a queued sale names as its
 * cashier, when it still exists, is active and may use a till; null
 * otherwise (the replay then falls back to the operator).
 */
export function loadPosOperatorById(userId: string): Promise<PosOperator | null> {
  return loadTillOperator(userId);
}

/**
 * The colleagues who can take over a till: everyone with a PIN who may work
 * it now, and — with `registerId` — whose branches and registers include it.
 * Names only: this list is shown at the counter.
 */
export async function listPosOperators(options: { registerId?: string | null } = {}): Promise<Array<{ id: string; name: string }>> {
  const rows = await getDb().select({ id: users.id }).from(users).where(isNotNull(users.posPinHash)).orderBy(asc(users.id)).limit(500);
  const place = await registerPlace(options.registerId);
  const operators = await Promise.all(rows.map((row) => loadTillOperator(row.id)));
  return operators
    .filter((operator): operator is PosOperator => Boolean(operator))
    .filter((operator) => !place || operatorMayWork(operator, place))
    .map((operator) => ({ id: operator.id, name: operator.name || operator.email || "—" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function signingKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set");
  return createHmac("sha256", secret).update("pos-operator-v1").digest();
}

function sign(payload: string): string {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

export function issueOperatorToken(params: { operatorId: string; sessionUserId: string; now?: Date }): {
  token: string;
  expiresAt: Date;
} {
  const expiresAt = new Date((params.now ?? new Date()).getTime() + POS_OPERATOR_TTL_MS);
  const payload = Buffer.from(
    JSON.stringify({ o: params.operatorId, s: params.sessionUserId, e: expiresAt.getTime() }),
  ).toString("base64url");
  return { token: `${payload}.${sign(payload)}`, expiresAt };
}

/** The operator a token names, when it is genuine, unexpired and this session user's. */
export function readOperatorToken(token: string | null | undefined, sessionUserId: string, now = new Date()): string | null {
  const [payload, signature] = String(token || "").split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { o?: string; s?: string; e?: number };
    if (data.s !== sessionUserId || typeof data.e !== "number" || data.e <= now.getTime() || !data.o) return null;
    return data.o;
  } catch {
    return null;
  }
}

/**
 * Check a colleague's PIN and hand back who they are. One refusal for "no
 * such cashier" and "wrong PIN" (the list of names is public at the till);
 * a locked PIN says so. With `registerId`, someone who does not work at that
 * register is refused the same way.
 */
export async function verifyOperatorPin(params: {
  operatorId: string;
  pin: string;
  registerId?: string | null;
  now?: Date;
}): Promise<PosOperator> {
  const now = params.now ?? new Date();
  const refused = () => new AuthorizationError("That PIN is not right");
  const operator = await loadTillOperator(params.operatorId);
  if (!operator) throw refused();
  const place = await registerPlace(params.registerId);
  if (params.registerId && !place) throw new NotFoundError("Register not found");
  if (place && !operatorMayWork(operator, place)) throw refused();

  // The PIN core (`checkPinAttempt`): attempts claimed before the check, five wrong lock it.
  const outcome = await checkPinAttempt(userPinRecord(operator.id), params.pin, now);
  if (outcome === "locked") throw new AuthorizationError("Too many wrong PINs. Try again in a few minutes.");
  if (outcome !== "ok") throw refused();
  // G6: at this register, with its branch's till rights (an approver's PIN included).
  if (place) assertOperatorAt(operator, place);
  return operator;
}

/**
 * G6: the operator with the till rights of the branch `registerId` stands
 * at, for the till to offer what the server will allow there. Unchanged when
 * the register is unknown or theirs to work nowhere (the write routes refuse).
 */
export async function operatorAtRegister(operator: PosOperator, registerId: string | null | undefined): Promise<PosOperator> {
  const place = await registerPlace(registerId);
  if (!place || !operatorMayWork(operator, place)) return operator;
  const narrowed = { ...operator };
  assertOperatorAt(narrowed, place);
  return narrowed;
}

type CookieReader = { get(name: string): { value: string } | undefined };

/** The session user as an operator, when no colleague is switched in. */
export function sessionOperator(user: SessionUserLike): PosOperator {
  return {
    id: user.id,
    name: user.name ?? "",
    email: user.email ?? "",
    isOwner: user.isOwner === true,
    roleSlug: user.roleSlug ?? null,
    permissions: [...user.permissions],
    locationIds: [...(user.locationIds ?? [])],
    registerIds: [...(user.registerIds ?? [])],
    switched: false,
  };
}

/**
 * Who is working the till: the switched-in colleague when the request carries
 * a genuine switch that still stands, else the signed-in user. Every POS write
 * route stamps the person and checks the right with THIS, never with
 * `session.user` directly:
 *
 * ```ts
 * const operator = await resolvePosOperator(session.user, request.cookies);
 * if (!hasPermission(operator.permissions, "pos.void")) throw new AuthorizationError();
 * assertOperatorAt(operator, { locationId, registerId });
 * sale.cashierId = operator.id;
 * ```
 */
export async function resolvePosOperator(sessionUser: SessionUserLike, cookies: CookieReader): Promise<PosOperator> {
  const operatorId = readOperatorToken(cookies.get(POS_OPERATOR_COOKIE)?.value, sessionUser.id);
  if (!operatorId || operatorId === sessionUser.id) return withBranchTill(sessionOperator(sessionUser), sessionUser.branchRoles);
  const operator = await loadTillOperator(operatorId);
  return operator ? { ...operator, switched: true } : withBranchTill(sessionOperator(sessionUser), sessionUser.branchRoles);
}
