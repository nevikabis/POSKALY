import "server-only";

import { asc, count, eq, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError } from "@/lib/api/errors";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { audit } from "@/lib/audit";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employees, hrDepartments } from "@/lib/pg/schema";

/**
 * Departments (docs/HRM_PLAN.md P6): a short list kept by hand in the
 * Employees page's "Departments" dialog. Seen with `hr.view`, changed with
 * `hr.manage_employees`. A department in use can be retired (kept on the
 * files that name it, offered to nobody new) or removed (the files keep no
 * department).
 */

export interface DepartmentView {
  id: string;
  name: string;
  position: number;
  isActive: boolean;
  employees: number;
}

function assertManage(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, "hr.manage_employees")) throw new AuthorizationError("You cannot change departments");
}

function nameTaken(name: string): ConflictError {
  return new ConflictError(`There is a department called ${name} already`);
}

export async function listDepartments(): Promise<DepartmentView[]> {
  const rows = await getDb()
    .select({
      id: hrDepartments._id,
      name: hrDepartments.name,
      position: hrDepartments.position,
      isActive: hrDepartments.isActive,
      employees: sql<number>`(select count(*)::int from ${employees} where ${employees.departmentId} = ${hrDepartments._id})`,
    })
    .from(hrDepartments)
    .orderBy(asc(hrDepartments.position), asc(sql`lower(${hrDepartments.name})`));
  return rows.map((row) => ({ ...row, employees: Number(row.employees) }));
}

async function readDepartment(id: string): Promise<DepartmentView> {
  const found = (await listDepartments()).find((row) => row.id === id);
  if (!found) throw new NotFoundError("Department");
  return found;
}

export async function createDepartment(actor: HrActor, input: { name: string }): Promise<DepartmentView> {
  assertManage(actor);
  const [{ next }] = await getDb().select({ next: count() }).from(hrDepartments);
  let id: string;
  try {
    const [created] = await getDb().insert(hrDepartments).values({ name: input.name, position: next }).returning({ _id: hrDepartments._id });
    id = created!._id;
  } catch (error) {
    if (isUniqueViolation(error, "hr_departments_name_key")) throw nameTaken(input.name);
    throw error;
  }
  await audit(actor.audit, {
    action: "CREATE",
    resource: "hrDepartment",
    resourceId: id,
    resourceName: input.name,
    changes: { after: { name: input.name }, summary: `Added the department ${input.name}` },
  });
  return readDepartment(id);
}

export async function updateDepartment(actor: HrActor, id: string, input: { name?: string; position?: number; isActive?: boolean }): Promise<DepartmentView> {
  assertManage(actor);
  if (!isValidId(id)) throw new NotFoundError("Department");
  const before = await readDepartment(id);
  try {
    await getDb().update(hrDepartments).set(input).where(eq(hrDepartments._id, id));
  } catch (error) {
    if (input.name && isUniqueViolation(error, "hr_departments_name_key")) throw nameTaken(input.name);
    throw error;
  }
  const after = await readDepartment(id);
  const fields = (["name", "position", "isActive"] as const).filter((key) => before[key] !== after[key]);
  if (fields.length > 0) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "hrDepartment",
      resourceId: id,
      resourceName: after.name,
      changes: {
        before: Object.fromEntries(fields.map((key) => [key, before[key]])),
        after: Object.fromEntries(fields.map((key) => [key, after[key]])),
        fields: [...fields],
        summary: `Changed the department ${after.name}`,
      },
    });
  }
  return after;
}

/** Removes a department; the files that named it keep no department (ON DELETE SET NULL). */
export async function deleteDepartment(actor: HrActor, id: string): Promise<void> {
  assertManage(actor);
  if (!isValidId(id)) throw new NotFoundError("Department");
  const before = await readDepartment(id);
  await getDb().delete(hrDepartments).where(eq(hrDepartments._id, id));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "hrDepartment",
    resourceId: id,
    resourceName: before.name,
    changes: {
      before: { name: before.name, employees: before.employees },
      summary: before.employees > 0 ? `Removed the department ${before.name}; ${before.employees} files now have none` : `Removed the department ${before.name}`,
    },
  });
}
