import "server-only";

import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, users } from "@/lib/pg/schema";
import {
  MAX_FAILED_PIN_ATTEMPTS,
  checkPinAttempt,
  sealPin,
  setOwnClockPin as writeOwnPin,
  userPinRecord,
  type PinRecord,
  type StoredPin,
} from "@/lib/pos/operator";

/**
 * The time clock's PIN (docs/HRM_PLAN.md P9): one PIN per person.
 *
 * - Someone with a login uses their register PIN (`users.pos_pin_*`, set on
 *   their profile, at the till or by a manager on the Team page).
 * - Someone without one has an HR file PIN (`employees.pin_*`), set by a
 *   manager with `hr.manage_employees` on the file.
 *
 * Both are checked by the till's own PIN core (lib/pos/operator.ts
 * `checkPinAttempt`): four to eight digits, five wrong tries lock it for five
 * minutes, and a wrong PIN, an unknown person and someone without a PIN all
 * get the same "That PIN is not right". A login's lock is the till's lock, so
 * the clock's keypad is no place to guess a PIN the till would refuse.
 *
 * A PIN is never logged, audited or returned; this module reads the
 * employee's PIN columns only by name.
 */

const refused = () => new AuthorizationError("That PIN is not right");
const locked = () => new AuthorizationError("Too many wrong PINs. Try again in a few minutes.");

/** Who a clock PIN belongs to, as the clock needs them. */
export interface ClockPerson {
  _id: string;
  code: string;
  name: string;
  userId: string | null;
  status: "active" | "ended";
  homeLocationId: string;
}

const PERSON_COLUMNS = {
  _id: employees._id,
  code: employees.code,
  name: employees.name,
  userId: employees.userId,
  status: employees.status,
  homeLocationId: employees.homeLocationId,
};

const EMPLOYEE_PIN_COLUMNS = {
  pinHash: employees.pinHash,
  pinSalt: employees.pinSalt,
  pinFailedAttempts: employees.pinFailedAttempts,
  pinLockedUntil: employees.pinLockedUntil,
};

function storedPinOf(row: { pinHash: string | null; pinSalt: string | null; pinFailedAttempts: number; pinLockedUntil: Date | null } | undefined): StoredPin | null {
  if (!row?.pinHash || !row.pinSalt) return null;
  return { hash: row.pinHash, salt: row.pinSalt, failedAttempts: row.pinFailedAttempts, lockedUntil: row.pinLockedUntil };
}

/** The four statements of a PIN check, on an HR file's own PIN: the register PIN's, column for column. */
export function employeePinRecord(employeeId: string): PinRecord {
  const unlockedAt = (now: Date) => or(isNull(employees.pinLockedUntil), lte(employees.pinLockedUntil, now));
  const mine = eq(employees._id, employeeId);
  return {
    async claimAttempt(now) {
      const [row] = await getDb()
        .update(employees)
        .set({ pinFailedAttempts: sql`${employees.pinFailedAttempts} + 1` })
        .where(and(mine, isNotNull(employees.pinHash), lt(employees.pinFailedAttempts, MAX_FAILED_PIN_ATTEMPTS), unlockedAt(now)))
        .returning(EMPLOYEE_PIN_COLUMNS);
      return storedPinOf(row);
    },
    async read() {
      const [row] = await getDb().select(EMPLOYEE_PIN_COLUMNS).from(employees).where(mine).limit(1);
      return storedPinOf(row);
    },
    async lock(hash, until, exhaustedAt) {
      await getDb()
        .update(employees)
        .set({ pinFailedAttempts: 0, pinLockedUntil: until })
        .where(
          exhaustedAt
            ? and(mine, eq(employees.pinHash, hash), gte(employees.pinFailedAttempts, MAX_FAILED_PIN_ATTEMPTS), unlockedAt(exhaustedAt))
            : and(mine, eq(employees.pinHash, hash)),
        );
    },
    async reset(hash) {
      await getDb().update(employees).set({ pinFailedAttempts: 0, pinLockedUntil: null }).where(and(mine, eq(employees.pinHash, hash)));
    },
  };
}

/** An HR file by id, as the clock reads it; null when there is none. */
export async function clockPersonById(employeeId: string): Promise<ClockPerson | null> {
  if (!isValidId(employeeId)) return null;
  const [row] = await getDb().select(PERSON_COLUMNS).from(employees).where(eq(employees._id, employeeId)).limit(1);
  return row ?? null;
}

/**
 * Checks the PIN typed at the time clock and hands back whose it is. An
 * unknown file, a file whose employment ended, someone without a PIN and a
 * wrong PIN are all "That PIN is not right"; a locked PIN says so.
 */
export async function verifyClockPin(params: { employeeId: string; pin: string; now?: Date }): Promise<ClockPerson> {
  const now = params.now ?? new Date();
  const person = await clockPersonById(params.employeeId);
  if (!person || person.status !== "active") throw refused();
  const record = person.userId ? userPinRecord(person.userId) : employeePinRecord(person._id);
  const outcome = await checkPinAttempt(record, params.pin, now);
  if (outcome === "locked") throw locked();
  if (outcome !== "ok") throw refused();
  return person;
}

/** Whether these HR files have a clock PIN (the login's register PIN, or their own), by id. */
export async function clockPinStates(people: ReadonlyArray<{ _id: string; userId: string | null; hasOwnPin: boolean }>): Promise<Map<string, boolean>> {
  const states = new Map(people.map((person) => [person._id, !person.userId && person.hasOwnPin]));
  const withLogin = people.filter((person) => person.userId);
  if (withLogin.length === 0) return states;
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.posPinHash), inArray(users.id, withLogin.map((person) => person.userId!))));
  const set = new Set(rows.map((row) => row.id));
  for (const person of withLogin) states.set(person._id, set.has(person.userId!));
  return states;
}

/** An HR file's clock PIN, as its card shows it: whose PIN it is and whether one is set. Never the PIN. */
export interface ClockPinState {
  /** The file has a login: its PIN is the register PIN, set elsewhere. */
  hasLogin: boolean;
  hasPin: boolean;
  /** Locked by wrong tries until then. */
  lockedUntil: string | null;
}

/**
 * The HR file, when the viewer's branches reach it (§4.2): a manager bound
 * to branches sees the people whose home or other branch is one of theirs.
 * Anyone else's file is "not found", as an unknown id is.
 */
async function personInScope(employeeId: string, scope: LocationScope): Promise<ClockPerson> {
  const person = await clockPersonById(employeeId);
  if (!person) throw new NotFoundError("Employee");
  if (scope.locationIds === null) return person;
  const others = await getDb().select({ locationId: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, person._id));
  const branches = [person.homeLocationId, ...others.map((row) => row.locationId)];
  if (!branches.some((id) => canAccessLocation(scope, id))) throw new NotFoundError("Employee");
  return person;
}

export async function clockPinStateOf(employeeId: string, scope: LocationScope): Promise<ClockPinState> {
  await assertHrOn();
  const person = await personInScope(employeeId, scope);
  const record = person.userId ? userPinRecord(person.userId) : employeePinRecord(person._id);
  const pin = await record.read();
  const lockedUntil = pin?.lockedUntil && new Date(pin.lockedUntil).getTime() > Date.now() ? new Date(pin.lockedUntil).toISOString() : null;
  return { hasLogin: Boolean(person.userId), hasPin: Boolean(pin), lockedUntil };
}

/** An HR file with a login keeps its PIN on the login: refused here, with where to set it. */
async function personWithoutLogin(employeeId: string, scope: LocationScope): Promise<ClockPerson> {
  const person = await personInScope(employeeId, scope);
  if (person.userId) {
    throw new ValidationError("This person has a login: their clock PIN is their register PIN, set on the Team page or their profile");
  }
  return person;
}

/** Sets (or replaces) the clock PIN of someone without a login (`hr.manage_employees`, checked by the route). */
export async function setEmployeeClockPin(employeeId: string, pin: string, scope: LocationScope, now = new Date()): Promise<ClockPerson> {
  await assertHrOn();
  const person = await personWithoutLogin(employeeId, scope);
  const sealed = await sealPin(pin);
  await getDb()
    .update(employees)
    .set({ pinHash: sealed.hash, pinSalt: sealed.salt, pinSetAt: now, pinFailedAttempts: 0, pinLockedUntil: null, version: sql`${employees.version} + 1` })
    .where(eq(employees._id, person._id));
  return person;
}

/** Clears the clock PIN of someone without a login: forgotten, or leaving. */
export async function clearEmployeeClockPin(employeeId: string, scope: LocationScope): Promise<ClockPerson> {
  await assertHrOn();
  const person = await personWithoutLogin(employeeId, scope);
  await getDb()
    .update(employees)
    .set({ pinHash: null, pinSalt: null, pinSetAt: null, pinFailedAttempts: 0, pinLockedUntil: null, version: sql`${employees.version} + 1` })
    .where(eq(employees._id, person._id));
  return person;
}

/**
 * Sets the signed-in person's own PIN for the clock while HR is on (P9):
 * everyone with an HR file, not only those who work the till. It is the same
 * register PIN (`setOwnPosPin` for someone at the till).
 */
export async function setOwnClockPin(userId: string, pin: string, now = new Date()): Promise<void> {
  await assertHrOn();
  if (!(await employeeOfUser(userId))) throw new ValidationError("You have no HR file, so a clock PIN would do nothing");
  await writeOwnPin(userId, pin, now);
}
