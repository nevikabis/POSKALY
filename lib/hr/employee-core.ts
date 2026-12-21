import "server-only";

import { and, asc, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import { ConflictError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, locations, users } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Logins and HR files (docs/HRM_PLAN.md D4, P2, §4.2): every login has
 * exactly one HR file, made with it, whether HR is switched on or not; an
 * employee may have no login at all.
 *
 * `ensureEmployeeForUser` is the one way a login gets its file: the Team's
 * `createStaffMember` calls it in its own transaction, the installer for the
 * owner once the first branch exists (`ensureEmployeesForAllUsers`), and the
 * hrm_backfill migration did it for every login there was. "Give a login" on
 * an HR file (W1-A) passes that file's id, so the new login joins it instead
 * of getting a second one.
 */

/** What an HR file is made from: the login's own fields. */
export interface EmployeeLoginFacts {
  id: string;
  name: string;
  phone?: string | null;
  jobTitle?: string | null;
  createdAt?: Date | null;
}

export interface EnsureEmployeeOptions {
  /** The login's branches in order: the first is home, the rest are its other branches. None: the default branch. */
  locationIds?: readonly string[];
  /** An existing HR file without a login to join, instead of making one ("Give a login", W1-A). */
  employeeId?: string;
  /** The settings already read in this request. */
  settings?: { general?: { timezone?: unknown } | null; hr?: unknown; numbering?: unknown };
}

/** The branch a login that works everywhere calls home: the default one, else the first made. */
async function defaultHomeBranch(executor: Executor): Promise<string | null> {
  const [row] = await executor
    .select({ _id: locations._id })
    .from(locations)
    .orderBy(desc(locations.isDefault), asc(locations.createdAt), asc(locations._id))
    .limit(1);
  return row?._id ?? null;
}

/**
 * The login's HR file id: the one it has, the one named by `employeeId`
 * (linked now), or a new one. Null only while the database has no branch at
 * all (an install before its first branch); `ensureEmployeesForAllUsers`
 * catches that login up later. Runs in the caller's transaction, so a
 * rolled-back login leaves no file and gives its number back.
 */
export async function ensureEmployeeForUser(tx: Tx, user: EmployeeLoginFacts, options: EnsureEmployeeOptions = {}): Promise<string | null> {
  const [existing] = await tx.select({ _id: employees._id }).from(employees).where(eq(employees.userId, user.id)).limit(1);
  if (existing) return existing._id;

  if (options.employeeId) {
    const [joined] = await tx
      .update(employees)
      .set({ userId: user.id, version: sql`${employees.version} + 1` })
      .where(and(eq(employees._id, options.employeeId), isNull(employees.userId)))
      .returning({ _id: employees._id });
    if (!joined) throw new ConflictError("That HR file already has a login, or no longer exists");
    return joined._id;
  }

  const branchIds = [...new Set((options.locationIds ?? []).filter(isValidId))];
  const home = branchIds[0] ?? (await defaultHomeBranch(tx));
  if (!home) return null;

  const settings = options.settings ?? (await getSettingsLean());
  const hr = normalizeHrSettings(settings.hr);
  const timeZone = resolveTimeZone(settings.general?.timezone);
  // An HR file is a setup record: never a branch code in its number.
  const code = await nextDocumentNumberFor("employee", {
    seedFrom: { column: employees.code },
    tx,
    settings: { numbering: settings.numbering } as Pick<ISettingsData, "numbering">,
  });
  const [created] = await tx
    .insert(employees)
    .values({
      code,
      userId: user.id,
      name: user.name,
      phone: user.phone || null,
      jobTitle: user.jobTitle || null,
      homeLocationId: home,
      hireDate: businessDay(user.createdAt ?? new Date(), timeZone),
      payFrequency: hr.defaultPayFrequency,
      workDays: [...hr.workDays],
    })
    .returning({ _id: employees._id });
  const others = branchIds.filter((id) => id !== home);
  if (others.length > 0) {
    await tx.insert(employeeLocations).values(others.map((locationId, position) => ({ employeeId: created!._id, locationId, position })));
  }
  return created!._id;
}

/**
 * Gives every login without an HR file one, each in its own transaction: the
 * owner made by the installer before its first branch existed, and any login
 * made outside the Team page. Returns how many files it made.
 */
export async function ensureEmployeesForAllUsers(): Promise<number> {
  const missing = await getDb()
    .select({ id: users.id, name: users.name, phone: users.phone, jobTitle: users.jobTitle, createdAt: users.createdAt })
    .from(users)
    .where(notExists(getDb().select({ one: sql`1` }).from(employees).where(eq(employees.userId, users.id))))
    .orderBy(asc(users.createdAt), asc(users.id));
  let made = 0;
  for (const user of missing) {
    const id = await withTransaction("hr.ensure-employee", (tx) => ensureEmployeeForUser(tx, user));
    if (id) made += 1;
  }
  return made;
}

/** A login's HR file, as the HR services need it to start from; null when the login has none. */
export interface EmployeeOfUser {
  _id: string;
  code: string;
  name: string;
  status: "active" | "ended";
  homeLocationId: string;
}

/**
 * The HR file of a login. My work and the till's clock look the signed-in
 * person up by this, never by an id a request sends (P32).
 */
export async function employeeOfUser(userId: string, executor: Executor = getDb()): Promise<EmployeeOfUser | null> {
  if (!isValidId(userId)) return null;
  const [row] = await executor
    .select({ _id: employees._id, code: employees.code, name: employees.name, status: employees.status, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  return row ?? null;
}
