import "server-only";

import { and, asc, eq, inArray, type SQL } from "drizzle-orm";
import { appliesToPerson } from "@/lib/hr/bonus-rules";
import type { HrAppliesTo } from "@/lib/hr/hr-values";
import { getDb } from "@/lib/pg/client";
import { employees, hrDepartments, roles, userExtraRoles, users } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * The people an appraisal round or a training is for (docs/HRM2_PLAN.md
 * §4.13, §4.14): everyone, or some departments, job titles, roles (their
 * login's main and extra roles) or people, matched as a bonus template
 * matches them (lib/hr/bonus-rules.ts `appliesToPerson`).
 */

export interface GroupPerson {
  _id: string;
  code: string;
  name: string;
  userId: string | null;
  jobTitle: string | null;
  departmentId: string | null;
  managerId: string | null;
  homeLocationId: string;
  hireDate: string;
  status: "active" | "ended";
  roleIds: string[];
}

/** The people of a condition (in the caller's scope), each with their login's roles. */
export async function groupPeople(where: SQL | undefined, executor: Executor = getDb()): Promise<GroupPerson[]> {
  const rows = await executor
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      userId: employees.userId,
      jobTitle: employees.jobTitle,
      departmentId: employees.departmentId,
      managerId: employees.managerId,
      homeLocationId: employees.homeLocationId,
      hireDate: employees.hireDate,
      status: employees.status,
    })
    .from(employees)
    .where(where)
    .orderBy(asc(employees.name), asc(employees.code));
  const userIds = rows.map((row) => row.userId).filter((id): id is string => Boolean(id));
  const rolesOf = new Map<string, string[]>();
  if (userIds.length > 0) {
    const [main, extra] = await Promise.all([
      executor.select({ userId: users.id, roleId: users.roleId }).from(users).where(inArray(users.id, userIds)),
      executor.select({ userId: userExtraRoles.userId, roleId: userExtraRoles.roleId }).from(userExtraRoles).where(inArray(userExtraRoles.userId, userIds)),
    ]);
    for (const row of [...main, ...extra]) if (row.roleId) rolesOf.set(row.userId, [...(rolesOf.get(row.userId) ?? []), row.roleId]);
  }
  return rows.map((row) => ({ ...row, roleIds: row.userId ? (rolesOf.get(row.userId) ?? []) : [] }));
}

/** Whether a person is in the group. */
export function inGroup(group: HrAppliesTo, person: Pick<GroupPerson, "_id" | "departmentId" | "jobTitle" | "roleIds">): boolean {
  return appliesToPerson(group, { id: person._id, departmentId: person.departmentId, jobTitle: person.jobTitle, roleIds: person.roleIds });
}

/** What a group screen offers to pick from: the departments, the roles and the job titles in use. */
export interface GroupOptions {
  departments: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string }>;
  jobTitles: string[];
}

export async function groupOptions(): Promise<GroupOptions> {
  const db = getDb();
  const [departments, roleRows, titles] = await Promise.all([
    db.select({ id: hrDepartments._id, name: hrDepartments.name }).from(hrDepartments).orderBy(asc(hrDepartments.name)),
    db.select({ id: roles._id, name: roles.name }).from(roles).orderBy(asc(roles.name)),
    db.selectDistinct({ title: employees.jobTitle }).from(employees).where(and(eq(employees.status, "active"))),
  ]);
  return {
    departments,
    roles: roleRows,
    jobTitles: [...new Set(titles.map((row) => row.title?.trim()).filter((title): title is string => Boolean(title)))].sort((a, b) => a.localeCompare(b)),
  };
}
