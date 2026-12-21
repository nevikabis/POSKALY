import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { NotFoundError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Whose pay a person may see (docs/HRM_PLAN.md §4.2): someone bound to some
 * branches sees the employees whose home branch or one of whose other
 * branches is theirs; everyone else sees every employee.
 *
 * Kept here for the pay services (W1-D) while the employee file's own
 * services (W1-A, lib/hr/employees.ts) are built beside it; both follow the
 * same rule, and the merge may fold this into theirs.
 */

/** The SQL condition "this employee is in the viewer's branches", on a column holding an employee id. */
export function employeeInScope(scope: LocationScope, employeeId: AnyPgColumn = employees._id): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.filter(isValidId);
  if (ids.length === 0) return sql`false`;
  const theirs = or(
    inArray(employees.homeLocationId, ids),
    sql`exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${inArray(employeeLocations.locationId, ids)})`,
  )!;
  // A query on employees itself takes the condition as it is; any other table names its employee by id.
  if (employeeId === employees._id) return theirs;
  return sql`${employeeId} in (select ${employees._id} from ${employees} where ${theirs})`;
}

/** An employee as the pay services start from. */
export interface PayEmployee {
  _id: string;
  code: string;
  name: string;
  status: "active" | "ended";
  homeLocationId: string;
  hireDate: string;
  endDate: string | null;
  payFrequency: string;
  workDays: number[];
}

/** The employee by id when the viewer may see them; 404 otherwise (another branch's reads as not there). */
export async function loadPayEmployee(id: string, scope: LocationScope, executor: Executor = getDb()): Promise<PayEmployee> {
  const [row] = isValidId(id)
    ? await executor
        .select({
          _id: employees._id,
          code: employees.code,
          name: employees.name,
          status: employees.status,
          homeLocationId: employees.homeLocationId,
          hireDate: employees.hireDate,
          endDate: employees.endDate,
          payFrequency: employees.payFrequency,
          workDays: employees.workDays,
        })
        .from(employees)
        .where(and(eq(employees._id, id), employeeInScope(scope)))
        .limit(1)
    : [];
  if (!row) throw new NotFoundError("Employee");
  return row;
}

/** `••••1234`: the last four of a bank account or an ID number, as the activity log keeps them (P34). */
export function maskNumber(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, "") ?? "";
  if (!text) return null;
  return `••••${text.slice(-4)}`;
}
