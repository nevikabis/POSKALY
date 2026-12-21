import "server-only";

import { eq, inArray, sql } from "drizzle-orm";
import { ApiError, AuthorizationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { employeeCsvColumnOf, employmentTypeOf, payFrequencyOf, type EmployeeCsvColumn } from "@/lib/hr/employee-csv-columns";
import { employeeInScope } from "@/lib/hr/employee-rules";
import { EmployeeCreateSchema, EmployeeUpdateSchema } from "@/lib/hr/employee-schemas";
import { createEmployee, loadVisibleEmployee, updateEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrDepartments, locations } from "@/lib/pg/schema";

/**
 * Employees from a CSV (docs/HRM_PLAN.md P39), sent by the dialog a chunk at a
 * time: first every chunk as a preview that writes nothing, then for real.
 *
 * - A row whose number is an existing file updates it; its blank cells keep
 *   what the file has. Any other row adds someone without a login, and needs
 *   a name, a home branch code and a hire date.
 * - Branches by code (or name), only the importer's own; departments by
 *   name, a new name added as a department.
 * - Private columns take `hr.view_private`, pay columns `hr.view_pay`: a file
 *   carrying them is refused whole for someone without the key.
 * - Rows of someone with a login change their login's name, phone and job
 *   title too, under the Team page's guard; their email stays the login's.
 * - One activity log row for each chunk that wrote anything: how many, never
 *   the private or pay values.
 */

export type ImportStatus = "create" | "update" | "error";

export interface EmployeeImportProblem {
  row: number;
  status: ImportStatus;
  message: string;
}

export interface EmployeeImportResult {
  counts: Record<ImportStatus, number>;
  problems: EmployeeImportProblem[];
  newDepartments: string[];
}

interface ParsedRow {
  row: number;
  status: ImportStatus;
  existingId?: string;
  input?: Record<string, unknown>;
  pay?: Record<string, string | null>;
  department?: string;
  message?: string;
}

const PAY_KEYS = ["bankAccountName", "bankName", "bankAccountNumber", "bankRouting", "taxId"] as const;

/** The columns a file's headers name; private or pay ones refused for someone without the key. */
function mapHeaders(actor: HrActor, headers: readonly string[]): Array<EmployeeCsvColumn | undefined> {
  const columns = headers.map((header) => employeeCsvColumnOf(header));
  if (!columns.some((column) => column?.key === "code" || column?.key === "name")) {
    throw new ApiError("The file has neither a Number nor a Name column", 400, "IMPORT_HEADERS");
  }
  if (columns.some((column) => column?.tier === "private") && !hrCan(actor, "hr.view_private")) {
    throw new AuthorizationError("This file has personal columns (date of birth, address, national ID): importing them takes the permission to see personal details");
  }
  if (columns.some((column) => column?.tier === "pay") && !hrCan(actor, "hr.view_pay")) {
    throw new AuthorizationError("This file has bank or tax columns: importing them takes the permission to see pay");
  }
  return columns;
}

function firstIssue(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.map(String).join(".") || "row"}: ${issue.message}` : "This row is not valid";
}

export async function importEmployeeRows(
  actor: HrActor,
  chunk: { headers: string[]; rows: Array<{ row: number; cells: string[] }>; dryRun: boolean; fileName?: string },
): Promise<EmployeeImportResult> {
  if (!hrCan(actor, "hr.manage_employees")) throw new AuthorizationError("You cannot import employees");
  const columns = mapHeaders(actor, chunk.headers);
  const db = getDb();

  const branches = await db.select({ _id: locations._id, code: locations.code, name: locations.name }).from(locations);
  const branchOf = (value: string) => {
    const plain = value.trim().toLowerCase();
    return branches.find((branch) => (branch.code ?? "").toLowerCase() === plain) ?? branches.find((branch) => branch.name.toLowerCase() === plain);
  };
  const departments = await db.select({ _id: hrDepartments._id, name: hrDepartments.name }).from(hrDepartments);
  const departmentOf = (name: string) => departments.find((entry) => entry.name.toLowerCase() === name.trim().toLowerCase());

  const codes = chunk.rows
    .map((row) => row.cells[columns.findIndex((column) => column?.key === "code")]?.trim())
    .filter((code): code is string => Boolean(code));
  const existing = codes.length
    ? await db
        .select({
          _id: employees._id,
          code: employees.code,
          homeLocationId: employees.homeLocationId,
          otherLocationIds: sql<string[]>`coalesce((select array_agg(${employeeLocations.locationId}) from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id}), '{}'::text[])`,
        })
        .from(employees)
        .where(inArray(employees.code, codes))
    : [];
  const byCode = new Map(existing.map((row) => [row.code, row]));

  const seen = new Map<string, number>();
  const parsed: ParsedRow[] = chunk.rows.map(({ row, cells }) => {
    const value: Record<string, string> = {};
    columns.forEach((column, index) => {
      if (column) value[column.key] = (cells[index] ?? "").trim();
    });
    const code = value.code ?? "";
    if (code) {
      const earlier = seen.get(code);
      if (earlier) return { row, status: "error", message: `The number ${code} is also on row ${earlier}` };
      seen.set(code, row);
    }
    const found = code ? byCode.get(code) : undefined;
    if (found && !employeeInScope(actor.scope.locationIds, found)) {
      return { row, status: "error", message: `${code} works at a branch that is not yours` };
    }

    const input: Record<string, unknown> = {};
    for (const key of ["name", "legalGivenName", "legalFamilyName", "phone", "email", "jobTitle", "hireDate", "dateOfBirth", "address", "nationalId"]) {
      if (value[key]) input[key] = value[key];
    }
    if (code && !found) input.code = code;
    if (value.homeBranch) {
      const branch = branchOf(value.homeBranch);
      if (!branch) return { row, status: "error", message: `There is no branch with the code ${value.homeBranch}` };
      if (actor.scope.locationIds !== null && !actor.scope.locationIds.includes(branch._id)) {
        return { row, status: "error", message: `${value.homeBranch} is not one of your branches` };
      }
      input.homeLocationId = branch._id;
    }
    if (value.employmentType) {
      const type = employmentTypeOf(value.employmentType);
      if (!type) return { row, status: "error", message: `Employment type: use full_time, part_time, casual or contract` };
      input.employmentType = type;
    }
    if (value.payFrequency) {
      const frequency = payFrequencyOf(value.payFrequency);
      if (!frequency) return { row, status: "error", message: `Pay frequency: use monthly, biweekly or weekly` };
      input.payFrequency = frequency;
    }
    const department = value.department || undefined;
    if (department) {
      const known = departmentOf(department);
      if (known) input.departmentId = known._id;
    }
    const pay = Object.fromEntries(PAY_KEYS.filter((key) => value[key]).map((key) => [key, value[key]!.slice(0, 120)]));

    if (found) {
      if (Object.keys(input).length === 0) return { row, status: "update", existingId: found._id, input: {}, pay, department };
      const check = EmployeeUpdateSchema.safeParse(input);
      if (!check.success) return { row, status: "error", message: firstIssue(check.error) };
      return { row, status: "update", existingId: found._id, input: check.data, pay, department };
    }
    if (!input.name) return { row, status: "error", message: "A new employee needs a name" };
    if (!input.homeLocationId) return { row, status: "error", message: "A new employee needs a home branch code" };
    if (!input.hireDate) return { row, status: "error", message: "A new employee needs a hire date (YYYY-MM-DD)" };
    const check = EmployeeCreateSchema.safeParse(input);
    if (!check.success) return { row, status: "error", message: firstIssue(check.error) };
    return { row, status: "create", input: check.data, pay, department };
  });

  const newDepartments = [
    ...new Set(parsed.filter((row) => row.status !== "error" && row.department && !departmentOf(row.department)).map((row) => row.department!.trim())),
  ];
  const result: EmployeeImportResult = { counts: { create: 0, update: 0, error: 0 }, problems: [], newDepartments };
  const note = (row: ParsedRow, status: ImportStatus, message?: string) => {
    result.counts[status] += 1;
    if (message) result.problems.push({ row: row.row, status, message });
  };

  if (chunk.dryRun) {
    for (const row of parsed) note(row, row.status, row.message);
    return result;
  }

  for (const name of newDepartments) {
    const [made] = await db.insert(hrDepartments).values({ name }).onConflictDoNothing().returning({ _id: hrDepartments._id, name: hrDepartments.name });
    if (made) departments.push(made);
    else departments.push(...(await db.select({ _id: hrDepartments._id, name: hrDepartments.name }).from(hrDepartments).where(sql`lower(${hrDepartments.name}) = lower(${name})`)));
  }

  for (const row of parsed) {
    if (row.status === "error") {
      note(row, "error", row.message);
      continue;
    }
    const input = { ...row.input };
    if (row.department && !input.departmentId) input.departmentId = departmentOf(row.department)?._id;
    try {
      let id: string;
      if (row.status === "update") {
        const current = await loadVisibleEmployee(actor, row.existingId!);
        if (Object.keys(input).length > 0) await updateEmployee(actor, current.id, { ...input, version: current.version }, { quiet: true });
        id = current.id;
      } else {
        id = (await createEmployee(actor, input as Parameters<typeof createEmployee>[1], { quiet: true })).id;
      }
      if (row.pay && Object.keys(row.pay).length > 0) {
        await db
          .update(employees)
          .set({ ...row.pay, version: sql`${employees.version} + 1` })
          .where(eq(employees._id, id));
      }
      note(row, row.status);
    } catch (error) {
      note(row, "error", error instanceof Error ? error.message : "This row was not saved");
    }
  }

  if (result.counts.create + result.counts.update > 0) {
    await audit(actor.audit, {
      action: "IMPORT",
      resource: "employee",
      resourceName: (chunk.fileName ? `import ${chunk.fileName}` : "import").slice(0, 120),
      changes: {
        after: { added: result.counts.create, updated: result.counts.update, departmentsAdded: newDepartments.length },
        summary: `Imported employees: ${result.counts.create} added, ${result.counts.update} updated${result.counts.error ? `, ${result.counts.error} rows left out` : ""}`,
      },
      metadata: { leftOut: result.problems.filter((problem) => problem.status === "error").map((problem) => problem.row) },
    });
  }
  return result;
}
