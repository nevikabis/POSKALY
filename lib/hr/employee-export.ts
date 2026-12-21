import "server-only";

import { asc, eq, sql } from "drizzle-orm";
import { csvLine, datedCsvFilename } from "@/lib/catalog/csv";
import { employeeCsvColumns } from "@/lib/hr/employee-csv-columns";
import type { EmployeeListQuery } from "@/lib/hr/employee-schemas";
import { viewerTiers } from "@/lib/hr/employee-view";
import { employeeListWhere } from "@/lib/hr/employees";
import type { HrActor } from "@/lib/hr/hr-actor";
import { getDb } from "@/lib/pg/client";
import { employees, hrDepartments, locations } from "@/lib/pg/schema";

/**
 * HR → Employees → Export (docs/HRM_PLAN.md P39): the list's filters, every
 * page, in the import's columns, so the file imports back as it is. The
 * columns follow the reader's tiers (P4): private ones only with
 * `hr.view_private`, bank and tax ID only with `hr.view_pay`.
 */

/** A team is dozens of people; this only keeps one request from reading a table. */
const MAX_EXPORT_ROWS = 5000;

export async function buildEmployeeExport(
  actor: HrActor,
  query: Partial<EmployeeListQuery>,
): Promise<{ filename: string; lines: string[]; rowCount: number }> {
  const columns = employeeCsvColumns(viewerTiers({ permissions: actor.isOwner ? ["hr.view_private", "hr.view_pay"] : actor.permissions }));
  const rows = await getDb()
    .select({
      employee: employees,
      department: hrDepartments.name,
      branchCode: locations.code,
      branchName: locations.name,
    })
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .innerJoin(locations, eq(locations._id, employees.homeLocationId))
    .where(await employeeListWhere(actor, query))
    .orderBy(asc(sql`lower(${employees.name})`), asc(employees.code))
    .limit(MAX_EXPORT_ROWS);

  const cell = (row: (typeof rows)[number], key: string): unknown => {
    const e = row.employee;
    switch (key) {
      case "department":
        return row.department ?? "";
      case "homeBranch":
        return row.branchCode || row.branchName;
      default:
        return (e as Record<string, unknown>)[key] ?? "";
    }
  };
  return {
    filename: datedCsvFilename("employees"),
    lines: [csvLine(columns.map((column) => column.header)), ...rows.map((row) => csvLine(columns.map((column) => cell(row, column.key))))],
    rowCount: rows.length,
  };
}
