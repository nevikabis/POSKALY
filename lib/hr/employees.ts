import "server-only";

import { and, asc, count, desc, eq, exists, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { keysBeyond, staffActorOf } from "@/lib/access/staff-rules";
import { normalizeStaffPhone, requireStaffMember } from "@/lib/access/team-users";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { audit } from "@/lib/audit";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { dateFilterDays } from "@/lib/dates/date-filter";
import { copyChecklist } from "@/lib/hr/checklists";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { employeeInScope, normalizeWorkDays, reportsToProblem } from "@/lib/hr/employee-rules";
import type { EmployeeCreateInput, EmployeeListQuery, EmployeeUpdateInput } from "@/lib/hr/employee-schemas";
import {
  employeeView,
  maskIdentifier,
  PRIVATE_FIELDS,
  type EmployeeListRow,
  type EmployeeRecord,
  type EmployeeView,
} from "@/lib/hr/employee-view";
import { writePersonFields, type PersonFields } from "@/lib/hr/person-fields";
import { probationStartValues } from "@/lib/hr/probation-rules";
import { isValidId } from "@/lib/ids";
import { assertLocationsInScope } from "@/lib/locations/locations";
import { getDb } from "@/lib/pg/client";
import {
  employeeAdvances,
  employeeChecklistItems,
  employeeDocuments,
  employeeLocations,
  employeeNotes,
  employeeOneOffItems,
  employeePayItems,
  employeePayRates,
  employees,
  hrDepartments,
  hrLeaveLedger,
  hrLeaveRequests,
  hrShifts,
  hrTimeEntries,
  locations,
  payRunLines,
  users,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * The employee file (docs/HRM_PLAN.md §4.2, §6.3 W1-A): the list, a file read
 * through `employeeView`, an employee added without a login, a file changed
 * tier by tier, and an existing login linked to a file.
 *
 * Who may do what:
 * - see (`hr.view`): the work tier, of the files at the viewer's branches;
 * - change the work tier (`hr.manage_employees`), and the private tier with
 *   `hr.view_private` too; bank and tax ID are the Pay tab's (W1-D);
 * - name, phone and job title of someone with a login are that login's too
 *   (`writePersonFields`): changing them from HR takes what the Team page
 *   takes, so a manager cannot reach a login they could not edit there.
 */

const MANAGE = "hr.manage_employees";

// ---------------------------------------------------------------------------
// Reading

/** The other branches of each file, in their saved order. */
function otherLocationIdsSql(): SQL<string[]> {
  return sql<string[]>`coalesce((
    select array_agg(${employeeLocations.locationId} order by ${employeeLocations.position})
    from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id}
  ), '{}'::text[])`;
}

/** Visible to a branch-bound reader: home, or one of the other branches, is theirs. */
function inScopeSql(scope: HrActor["scope"]): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = [...scope.locationIds];
  if (ids.length === 0) return sql`false`;
  return or(
    inArray(employees.homeLocationId, ids),
    exists(
      getDb()
        .select({ one: sql`1` })
        .from(employeeLocations)
        .where(and(eq(employeeLocations.employeeId, employees._id), inArray(employeeLocations.locationId, ids))),
    ),
  );
}

const managers = alias(employees, "hr_manager");

async function readRecord(id: string, executor: Executor = getDb()): Promise<EmployeeRecord | null> {
  if (!isValidId(id)) return null;
  const [row] = await executor
    .select({
      employee: employees,
      otherLocationIds: otherLocationIdsSql(),
      departmentName: hrDepartments.name,
      managerCode: managers.code,
      managerName: managers.name,
      loginEmail: users.email,
      loginStatus: users.status,
      loginIsOwner: users.isOwner,
      loginPinSetAt: users.posPinSetAt,
    })
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .leftJoin(managers, eq(managers._id, employees.managerId))
    .leftJoin(users, eq(users.id, employees.userId))
    .where(eq(employees._id, id))
    .limit(1);
  if (!row) return null;
  const e = row.employee;
  const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);
  return {
    id: e._id,
    code: e.code,
    userId: e.userId ?? null,
    name: e.name,
    legalGivenName: e.legalGivenName ?? null,
    legalFamilyName: e.legalFamilyName ?? null,
    phone: e.phone ?? null,
    email: e.email ?? null,
    jobTitle: e.jobTitle ?? null,
    departmentId: e.departmentId ?? null,
    managerId: e.managerId ?? null,
    homeLocationId: e.homeLocationId,
    otherLocationIds: (row.otherLocationIds ?? []).map(String),
    employmentType: e.employmentType,
    status: e.status,
    hireDate: e.hireDate,
    endDate: e.endDate ?? null,
    endReason: e.endReason ?? null,
    endNote: e.endNote ?? null,
    payFrequency: e.payFrequency,
    workDays: (e.workDays ?? []) as EmployeeRecord["workDays"],
    overtimeEligible: e.overtimeEligible,
    emergencyName: e.emergencyName ?? null,
    emergencyPhone: e.emergencyPhone ?? null,
    emergencyRelation: e.emergencyRelation ?? null,
    dateOfBirth: e.dateOfBirth ?? null,
    address: e.address ?? null,
    nationalId: e.nationalId ?? null,
    bankAccountName: e.bankAccountName ?? null,
    bankName: e.bankName ?? null,
    bankAccountNumber: e.bankAccountNumber ?? null,
    bankRouting: e.bankRouting ?? null,
    taxId: e.taxId ?? null,
    erasedAt: iso(e.erasedAt),
    version: e.version,
    createdAt: iso(e.createdAt) ?? new Date(0).toISOString(),
    updatedAt: iso(e.updatedAt) ?? new Date(0).toISOString(),
    departmentName: row.departmentName ?? null,
    manager: e.managerId && row.managerCode ? { id: e.managerId, code: row.managerCode, name: row.managerName ?? "" } : null,
    login: e.userId && row.loginEmail ? { id: e.userId, email: row.loginEmail, status: row.loginStatus ?? "active", isOwner: row.loginIsOwner === true } : null,
    hasPin: e.userId ? Boolean(row.loginPinSetAt) : Boolean(e.pinSetAt),
  };
}

/**
 * The file, when the actor may see it; a 404 otherwise, as for a file that
 * does not exist (a branch-bound manager does not learn of other branches'
 * staff).
 */
export async function loadVisibleEmployee(actor: Pick<HrActor, "scope">, id: string, executor?: Executor): Promise<EmployeeRecord> {
  const record = await readRecord(id, executor);
  if (!record || !employeeInScope(actor.scope.locationIds, record)) throw new NotFoundError("Employee");
  return record;
}

/** One file as the actor may see it (P4). */
export async function getEmployee(actor: HrActor, id: string): Promise<EmployeeView> {
  return employeeView(await loadVisibleEmployee(actor, id), actor);
}

export interface EmployeeListResult {
  items: EmployeeListRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** The filters of the list, as SQL; shared by the page and the CSV export. */
export async function employeeListWhere(actor: Pick<HrActor, "scope">, query: Partial<EmployeeListQuery>): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [inScopeSql(actor.scope)];
  if (query.status && query.status !== "all") conditions.push(eq(employees.status, query.status));
  if (query.employmentType && query.employmentType !== "all") conditions.push(eq(employees.employmentType, query.employmentType));
  if (query.locationId && query.locationId !== "all") {
    const id = query.locationId;
    conditions.push(
      or(
        eq(employees.homeLocationId, id),
        exists(
          getDb()
            .select({ one: sql`1` })
            .from(employeeLocations)
            .where(and(eq(employeeLocations.employeeId, employees._id), eq(employeeLocations.locationId, id))),
        ),
      ),
    );
  }
  if (query.departmentId === "none") conditions.push(isNull(employees.departmentId));
  else if (query.departmentId && query.departmentId !== "all") conditions.push(eq(employees.departmentId, query.departmentId));
  if (query.login === "with") conditions.push(isNotNull(employees.userId));
  if (query.login === "without") conditions.push(isNull(employees.userId));
  if (query.search) {
    const pattern = `%${query.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    const digits = query.search.replace(/[^\d]/g, "");
    conditions.push(
      or(
        ilike(employees.name, pattern),
        ilike(employees.code, pattern),
        ...(digits.length >= 3 ? [ilike(employees.phone, `%${digits}%`)] : []),
      ),
    );
  }
  if (query.hired && query.hired !== "all") {
    const settings = await getSettingsLean();
    const days = dateFilterDays(query.hired, businessDay(new Date(), resolveTimeZone(settings.general?.timezone)));
    if (days) conditions.push(sql`${employees.hireDate} between ${days.from} and ${days.to}`);
  }
  const live = conditions.filter((condition): condition is SQL => Boolean(condition));
  return live.length > 0 ? and(...live) : undefined;
}

/** HR → Employees: a page of the files the actor may see, by the list's filters. */
export async function listEmployees(actor: HrActor, query: EmployeeListQuery): Promise<EmployeeListResult> {
  const where = await employeeListWhere(actor, query);
  const direction = query.sortOrder === "desc" ? desc : asc;
  const order =
    query.sortBy === "code"
      ? [direction(employees.code)]
      : query.sortBy === "hireDate"
        ? [direction(employees.hireDate), asc(employees.name)]
        : [direction(sql`lower(${employees.name})`), asc(employees.code)];
  const db = getDb();
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: employees._id,
        code: employees.code,
        name: employees.name,
        phone: employees.phone,
        jobTitle: employees.jobTitle,
        departmentId: employees.departmentId,
        departmentName: hrDepartments.name,
        homeLocationId: employees.homeLocationId,
        homeLocationName: locations.name,
        employmentType: employees.employmentType,
        status: employees.status,
        hireDate: employees.hireDate,
        userId: employees.userId,
      })
      .from(employees)
      .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
      .innerJoin(locations, eq(locations._id, employees.homeLocationId))
      .where(where)
      .orderBy(...order, asc(employees._id))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(employees).where(where),
  ]);
  const totalCount = total?.total ?? 0;
  return {
    items: rows.map(({ userId, ...row }) => ({ ...row, departmentName: row.departmentName ?? null, hasLogin: Boolean(userId) })),
    total: totalCount,
    page: query.page,
    limit: query.limit,
    totalPages: Math.max(1, Math.ceil(totalCount / query.limit)),
  };
}

/** The HR file of a login, for the Team page's "HR file" link; null without one. */
export async function employeeLinkForUser(userId: string): Promise<{ id: string; code: string } | null> {
  if (!isValidId(userId)) return null;
  const [row] = await getDb().select({ id: employees._id, code: employees.code }).from(employees).where(eq(employees.userId, userId)).limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// The activity log

/** What an employee entry records (P34, §4.13): who they are, the national ID masked, never pay data. */
export function employeeAuditSnapshot(record: EmployeeRecord): Record<string, unknown> {
  return {
    code: record.code,
    name: record.name,
    legalGivenName: record.legalGivenName,
    legalFamilyName: record.legalFamilyName,
    phone: record.phone,
    email: record.email,
    jobTitle: record.jobTitle,
    departmentId: record.departmentId,
    managerId: record.managerId,
    homeLocationId: record.homeLocationId,
    otherLocationIds: record.otherLocationIds,
    employmentType: record.employmentType,
    hireDate: record.hireDate,
    payFrequency: record.payFrequency,
    workDays: record.workDays,
    overtimeEligible: record.overtimeEligible,
    emergencyName: record.emergencyName,
    emergencyPhone: record.emergencyPhone,
    emergencyRelation: record.emergencyRelation,
    dateOfBirth: record.dateOfBirth,
    address: record.address,
    nationalId: maskIdentifier(record.nationalId),
  };
}

function employeeName(record: Pick<EmployeeRecord, "code" | "name">): string {
  return `${record.code} ${record.name}`;
}

async function auditEmployeeChange(actor: HrActor, before: EmployeeRecord, after: EmployeeRecord): Promise<void> {
  const was = employeeAuditSnapshot(before);
  const now = employeeAuditSnapshot(after);
  const fields = Object.keys(now).filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]));
  if (fields.length === 0) return;
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceId: after.id,
    resourceName: employeeName(after),
    changes: {
      before: Object.fromEntries(fields.map((key) => [key, was[key]])),
      after: Object.fromEntries(fields.map((key) => [key, now[key]])),
      fields,
      summary: `Changed the HR file of ${employeeName(after)}: ${fields.join(", ")}`,
    },
  });
}

// ---------------------------------------------------------------------------
// Writing

/** `quiet`: no activity log row of its own (the CSV import writes one for the whole file). */
export interface WriteOptions {
  quiet?: boolean;
}

function assertCan(actor: HrActor, key: string, message: string): void {
  if (!hrCan(actor, key)) throw new AuthorizationError(message);
}

/**
 * Name, phone or job title of someone with a login is that login's too: the
 * Team page's guard applies (the Owner's account is the Owner's, and someone
 * else's only for whoever holds every key they hold).
 */
export async function assertMayChangeLoginPerson(actor: HrActor, userId: string): Promise<void> {
  if (userId === actor.id) return;
  const member = await requireStaffMember(staffActorOf(actor), userId);
  if (member.isOwner) throw new AuthorizationError("The owner's account is changed by the owner");
  if (keysBeyond(actor, member.permissions).length > 0) {
    throw new AuthorizationError("They hold permissions you do not, so their name and number are changed by someone who holds them");
  }
}

async function assertDepartment(id: string | null | undefined, executor: Executor): Promise<void> {
  if (!id) return;
  const [row] = await executor.select({ isActive: hrDepartments.isActive }).from(hrDepartments).where(eq(hrDepartments._id, id)).limit(1);
  if (!row) throw new ValidationError({ departmentId: ["That department does not exist"] });
}

/** The manager must be an HR file the actor may see, and never close a circle (P6). */
async function assertManager(actor: HrActor, employeeId: string | null, managerId: string | null | undefined, tx: Tx): Promise<void> {
  if (!managerId) return;
  const manager = await readRecord(managerId, tx);
  if (!manager || !employeeInScope(actor.scope.locationIds, manager)) throw new ValidationError({ managerId: ["That person does not exist"] });
  if (!employeeId) return;
  if (managerId === employeeId) throw new ValidationError({ managerId: ["Nobody reports to themselves"] });
  const chain = await tx.execute<{ id: string; manager_id: string | null }>(sql`
    with recursive up(id, manager_id, depth) as (
      select ${employees._id}, ${employees.managerId}, 0 from ${employees} where ${employees._id} = ${managerId}
      union all
      select e.id, e.manager_id, up.depth + 1 from ${employees} e join up on e.id = up.manager_id where up.depth < 200
    )
    select id, manager_id from up`);
  const managerOf = new Map(chain.rows.map((row) => [String(row.id), row.manager_id ? String(row.manager_id) : null]));
  const problem = reportsToProblem(employeeId, managerId, managerOf);
  if (problem === "self") throw new ValidationError({ managerId: ["Nobody reports to themselves"] });
  if (problem === "circle") throw new ValidationError({ managerId: ["That would make a circle: this person is above them already"] });
}

function codeTakenError(code: string): ConflictError {
  return new ConflictError(`Another employee already has the number ${code}`);
}

/** Employees → Add employee: someone without a login (§4.2). */
export async function createEmployee(actor: HrActor, input: EmployeeCreateInput, options: WriteOptions = {}): Promise<EmployeeView> {
  assertCan(actor, MANAGE, "You cannot add employees");
  const privateGiven = PRIVATE_FIELDS.some((field) => input[field] !== undefined && input[field] !== null);
  if (privateGiven) assertCan(actor, "hr.view_private", "Personal details take the permission to see them");
  const others = [...new Set(input.otherLocationIds ?? [])].filter((id) => id !== input.homeLocationId);
  await assertLocationsInScope(actor.scope, [input.homeLocationId, ...others]);
  const phone = input.phone === undefined ? null : await normalizeStaffPhone(input.phone);
  const emergencyPhone = input.emergencyPhone ? await normalizeStaffPhone(input.emergencyPhone) : null;
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);

  let id: string;
  try {
    id = await withTransaction("hr.employee_create", async (tx) => {
      await assertDepartment(input.departmentId, tx);
      await assertManager(actor, null, input.managerId, tx);
      const code =
        input.code?.trim() ||
        (await nextDocumentNumberFor("employee", {
          seedFrom: { column: employees.code },
          tx,
          settings: { numbering: settings.numbering } as Pick<ISettingsData, "numbering">,
        }));
      const [created] = await tx
        .insert(employees)
        .values({
          code,
          name: input.name,
          legalGivenName: input.legalGivenName ?? null,
          legalFamilyName: input.legalFamilyName ?? null,
          phone,
          email: input.email ?? null,
          jobTitle: input.jobTitle ?? null,
          departmentId: input.departmentId ?? null,
          managerId: input.managerId ?? null,
          homeLocationId: input.homeLocationId,
          employmentType: input.employmentType ?? "full_time",
          hireDate: input.hireDate,
          payFrequency: input.payFrequency ?? hr.defaultPayFrequency,
          workDays: input.workDays ? normalizeWorkDays(input.workDays) : [...hr.workDays],
          overtimeEligible: input.overtimeEligible ?? true,
          emergencyName: input.emergencyName ?? null,
          emergencyPhone,
          emergencyRelation: input.emergencyRelation ?? null,
          dateOfBirth: input.dateOfBirth ?? null,
          address: input.address ?? null,
          nationalId: input.nationalId ?? null,
          // HRM2 §4.10: on probation from the first day while Settings → HR switches it on.
          ...probationStartValues(settings.hr, input.hireDate),
        })
        .returning({ _id: employees._id });
      if (others.length > 0) {
        await tx.insert(employeeLocations).values(others.map((locationId, position) => ({ employeeId: created!._id, locationId, position })));
      }
      // W3-A, P33: their own copy of Settings → HR's joining checklist.
      await copyChecklist(tx, created!._id, "onboarding", settings);
      return created!._id;
    });
  } catch (error) {
    if (isUniqueViolation(error, "employees_code_key")) throw codeTakenError(input.code ?? "");
    throw error;
  }
  const record = (await readRecord(id))!;
  if (options.quiet) return employeeView(record, actor);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "employee",
    resourceId: record.id,
    resourceName: employeeName(record),
    changes: { after: employeeAuditSnapshot(record), summary: `Added ${employeeName(record)} (no login)` },
  });
  return employeeView(record, actor);
}

/**
 * Changes a file, tier by tier: the work tier takes `hr.manage_employees`, the
 * private tier `hr.view_private` too. Name, phone and job title go through
 * `writePersonFields`, so a login's Team record changes with them.
 */
export async function updateEmployee(actor: HrActor, id: string, input: EmployeeUpdateInput, options: WriteOptions = {}): Promise<EmployeeView> {
  assertCan(actor, MANAGE, "You cannot change HR files");
  const before = await loadVisibleEmployee(actor, id);
  if (input.version !== undefined && input.version !== before.version) {
    throw new ConflictError("Someone else changed this file since you opened it. Reload it and make your change again.");
  }
  if (before.erasedAt && PRIVATE_FIELDS.some((field) => input[field] !== undefined)) {
    throw new ValidationError("This file's personal details were erased");
  }
  if (PRIVATE_FIELDS.some((field) => input[field] !== undefined)) {
    assertCan(actor, "hr.view_private", "Personal details take the permission to see them");
  }

  const person: PersonFields = {};
  if (input.name !== undefined && input.name !== before.name) person.name = input.name;
  if (input.jobTitle !== undefined && (input.jobTitle ?? null) !== before.jobTitle) person.jobTitle = input.jobTitle ?? null;
  if (input.phone !== undefined) {
    const phone = await normalizeStaffPhone(input.phone);
    if (phone !== before.phone) person.phone = phone;
  }
  if (Object.keys(person).length > 0 && before.userId) await assertMayChangeLoginPerson(actor, before.userId);

  const home = input.homeLocationId ?? before.homeLocationId;
  // A branch-bound actor sees only their own branches in the form: the file's other branches beyond theirs stay.
  const mine = actor.scope.locationIds;
  const keptBeyond = mine === null ? [] : before.otherLocationIds.filter((locationId) => !mine.includes(locationId));
  const others =
    input.otherLocationIds !== undefined || input.homeLocationId !== undefined
      ? [...new Set([...(input.otherLocationIds ?? before.otherLocationIds), ...(input.otherLocationIds !== undefined ? keptBeyond : [])])].filter(
          (locationId) => locationId !== home,
        )
      : null;
  if (input.homeLocationId !== undefined || input.otherLocationIds !== undefined) {
    // Branches the actor does not work at stay as they were; the ones changed must be theirs.
    const changed = [home, ...(others ?? [])].filter((locationId) => locationId !== before.homeLocationId && !before.otherLocationIds.includes(locationId));
    await assertLocationsInScope(actor.scope, changed);
  }

  const set: Partial<typeof employees.$inferInsert> = {};
  if (input.code !== undefined && input.code !== before.code) set.code = input.code;
  if (input.legalGivenName !== undefined) set.legalGivenName = input.legalGivenName;
  if (input.legalFamilyName !== undefined) set.legalFamilyName = input.legalFamilyName;
  if (input.email !== undefined) {
    // A login's email is the login's (P2): the file keeps one only for someone without.
    if (before.userId && input.email) throw new ValidationError({ email: ["Their email is their login's: change it on the Team page"] });
    set.email = input.email;
  }
  if (input.departmentId !== undefined) set.departmentId = input.departmentId;
  if (input.managerId !== undefined) set.managerId = input.managerId;
  if (input.homeLocationId !== undefined) set.homeLocationId = input.homeLocationId;
  if (input.employmentType !== undefined) set.employmentType = input.employmentType;
  if (input.hireDate !== undefined) {
    if (before.endDate && input.hireDate > before.endDate) throw new ValidationError({ hireDate: ["The start date is after the end date"] });
    set.hireDate = input.hireDate;
  }
  if (input.payFrequency !== undefined) set.payFrequency = input.payFrequency;
  if (input.workDays !== undefined) set.workDays = normalizeWorkDays(input.workDays);
  if (input.overtimeEligible !== undefined) set.overtimeEligible = input.overtimeEligible;
  if (input.emergencyName !== undefined) set.emergencyName = input.emergencyName;
  if (input.emergencyPhone !== undefined) set.emergencyPhone = input.emergencyPhone ? await normalizeStaffPhone(input.emergencyPhone) : null;
  if (input.emergencyRelation !== undefined) set.emergencyRelation = input.emergencyRelation;
  if (input.dateOfBirth !== undefined) set.dateOfBirth = input.dateOfBirth;
  if (input.address !== undefined) set.address = input.address;
  if (input.nationalId !== undefined) set.nationalId = input.nationalId;

  try {
    await withTransaction("hr.employee_update", async (tx) => {
      const [locked] = await tx.select({ version: employees.version }).from(employees).where(eq(employees._id, id)).for("update");
      if (!locked || locked.version !== before.version) {
        throw new ConflictError("Someone else changed this file since you opened it. Reload it and make your change again.");
      }
      await assertDepartment(set.departmentId, tx);
      if (set.managerId !== undefined) await assertManager(actor, id, set.managerId, tx);
      if (Object.keys(set).length > 0) {
        await tx
          .update(employees)
          .set({ ...set, version: sql`${employees.version} + 1` })
          .where(eq(employees._id, id));
      }
      if (others) {
        await tx.delete(employeeLocations).where(eq(employeeLocations.employeeId, id));
        if (others.length > 0) await tx.insert(employeeLocations).values(others.map((locationId, position) => ({ employeeId: id, locationId, position })));
      }
      await writePersonFields(tx, { employeeId: id, userId: before.userId }, person);
      if (Object.keys(set).length === 0 && Object.keys(person).length === 0 && others) {
        await tx.update(employees).set({ version: sql`${employees.version} + 1` }).where(eq(employees._id, id));
      }
    });
  } catch (error) {
    if (isUniqueViolation(error, "employees_code_key")) throw codeTakenError(input.code ?? "");
    throw error;
  }
  const after = (await readRecord(id))!;
  if (!options.quiet) await auditEmployeeChange(actor, before, after);
  return employeeView(after, actor);
}

// ---------------------------------------------------------------------------
// Logins (§4.2)

/** Whether an HR file holds any record of work: time, leave, pay, notes, documents, shifts, advances, checklists. */
async function fileHasRecords(employeeId: string, executor: Executor): Promise<boolean> {
  const probes = [
    executor.select({ one: sql`1` }).from(hrTimeEntries).where(eq(hrTimeEntries.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(hrShifts).where(eq(hrShifts.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(hrLeaveRequests).where(eq(hrLeaveRequests.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(hrLeaveLedger).where(eq(hrLeaveLedger.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeePayRates).where(eq(employeePayRates.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeePayItems).where(eq(employeePayItems.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeeOneOffItems).where(eq(employeeOneOffItems.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(payRunLines).where(eq(payRunLines.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeeAdvances).where(eq(employeeAdvances.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeeNotes).where(eq(employeeNotes.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeeDocuments).where(eq(employeeDocuments.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employeeChecklistItems).where(eq(employeeChecklistItems.employeeId, employeeId)).limit(1),
    executor.select({ one: sql`1` }).from(employees).where(eq(employees.managerId, employeeId)).limit(1),
  ];
  const found = await Promise.all(probes);
  return found.some((rows) => rows.length > 0);
}

/**
 * "Link an existing login" (§4.2): the login joins this file, when the file
 * has no login and the login's own HR file is empty (nothing recorded on it):
 * that empty file is removed. Otherwise refused, with the other file named so
 * the screen can link to it. Name, phone and job title end up the same on
 * both: the file's where it has them, the login's where it does not.
 */
export async function linkExistingLogin(actor: HrActor, employeeId: string, userId: string): Promise<EmployeeView> {
  assertCan(actor, MANAGE, "You cannot change HR files");
  assertCan(actor, "staff.edit", "Linking a login takes the permission to edit staff");
  if (!isValidId(userId)) throw new NotFoundError("Staff member not found");
  const before = await loadVisibleEmployee(actor, employeeId);
  if (before.userId) throw new ConflictError("This HR file already has a login");
  // The Team page's own sight and rank rules: a login the actor could not edit stays out of reach.
  const member = await requireStaffMember(staffActorOf(actor), userId);
  if (member.isOwner && !actor.isOwner) throw new AuthorizationError("The owner's account is changed by the owner");
  if (userId !== actor.id && keysBeyond(actor, member.permissions).length > 0) {
    throw new AuthorizationError("They hold permissions you do not, so their login is linked by someone who holds them");
  }

  await withTransaction("hr.employee_link_login", async (tx) => {
    const [target] = await tx.select({ userId: employees.userId, version: employees.version }).from(employees).where(eq(employees._id, employeeId)).for("update");
    if (!target || target.userId) throw new ConflictError("This HR file already has a login");
    const [own] = await tx.select({ _id: employees._id, code: employees.code }).from(employees).where(eq(employees.userId, userId)).for("update");
    if (own) {
      if (await fileHasRecords(own._id, tx)) {
        throw new ConflictError(`That login has its own HR file with records on it (${own.code}): open that file instead`, {
          employeeId: own._id,
          code: own.code,
        });
      }
      await tx.delete(employeeLocations).where(eq(employeeLocations.employeeId, own._id));
      await tx.delete(employees).where(eq(employees._id, own._id));
    }
    // One PIN per person (P9): with a login, it is the login's register PIN.
    await tx
      .update(employees)
      .set({ userId, pinHash: null, pinSalt: null, pinSetAt: null, pinFailedAttempts: 0, pinLockedUntil: null, version: sql`${employees.version} + 1` })
      .where(eq(employees._id, employeeId));
    await writePersonFields(
      tx,
      { employeeId, userId },
      { name: before.name, phone: before.phone ?? (member.phone || null), jobTitle: before.jobTitle ?? (member.jobTitle || null) },
    );
  });
  const after = (await readRecord(employeeId))!;
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceId: after.id,
    resourceName: employeeName(after),
    changes: {
      before: { login: null },
      after: { login: member.email },
      fields: ["login"],
      summary: `Linked the login ${member.email} to the HR file of ${employeeName(after)}`,
    },
  });
  return employeeView(after, actor);
}

/**
 * "Give a login": the Team form that makes the login is prefilled from the
 * file. Only a file without a login, at one of the actor's branches.
 */
export async function loginPrefillFor(
  actor: Pick<HrActor, "scope">,
  employeeId: string,
): Promise<{ employeeId: string; name: string; email: string; phone: string; jobTitle: string; locationIds: string[] } | null> {
  const record = await readRecord(employeeId).catch(() => null);
  if (!record || record.userId || !employeeInScope(actor.scope.locationIds, record)) return null;
  return {
    employeeId: record.id,
    name: record.name,
    email: record.email ?? "",
    phone: record.phone ?? "",
    jobTitle: record.jobTitle ?? "",
    locationIds: [record.homeLocationId, ...record.otherLocationIds],
  };
}

/** For "Give a login": the file a new login is to join, refused unless the actor may and it has none. */
export async function assertJoinableEmployee(actor: Pick<HrActor, "scope" | "isOwner" | "permissions">, employeeId: string): Promise<void> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("Giving an HR file a login takes the permission to manage employees");
  const record = await readRecord(employeeId);
  if (!record || !employeeInScope(actor.scope.locationIds, record)) throw new NotFoundError("Employee");
  if (record.userId) throw new ConflictError("This HR file already has a login");
}
