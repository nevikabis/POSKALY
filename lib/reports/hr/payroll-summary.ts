import "server-only";

import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import * as z from "zod";
import { POSTED_RUN_STATUSES } from "@/lib/hr/pay-runs";
import { PAY_RUN_KINDS, type PayRunKind, type PayRunStatus } from "@/lib/hr/hr-values";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { payRunLines, payRuns } from "@/lib/pg/schema";
import { branchCondition, type ReportViewer } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * The payroll reports (docs/HRM_PLAN.md §4.16, W3-C) read the pay runs that
 * reached the books: approved, part paid or paid (a draft is not pay yet, a
 * void is gone). A run counts in the period its last day falls in, as the
 * pay run list files it; its journal is dated then (or on the approval day,
 * when that came first).
 *
 * Each person's line counts at their home branch, the branch whose journal
 * it posted in, so a viewer kept to some branches (§4.2) reads their branches'
 * people, also on a run for the whole business. The department is the one
 * the line kept when the run was worked out. Every figure is pay, so the
 * catalogue opens these reports only with `hr.view_pay` too (P4).
 *
 * HRM2 (docs/HRM2_PLAN.md §4.5, §4.21): a festival bonus is a run of its own
 * (`kind` bonus). Every run counts unless `runKind` picks the monthly ones or
 * the bonus runs; the choice is offered only while bonus runs are switched on.
 */

/** Which runs a payroll report reads: every one, the monthly ones, or the bonus runs. */
export const RunKindParam = z.enum(["all", ...PAY_RUN_KINDS]).default("all");
export type RunKindFilter = z.infer<typeof RunKindParam>;

export interface PayrollLine {
  lineId: string;
  runId: string;
  number: string;
  kind: PayRunKind;
  title: string | null;
  periodStart: string;
  periodEnd: string;
  payDay: string;
  status: PayRunStatus;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  departmentName: string | null;
  locationId: string;
  gross: number;
  deductions: number;
  net: number;
  employerCost: number;
  paid: number;
}

/** The active lines of the posted runs (of a kind) whose period ends from `from` to `to`, at the branches the viewer reads. */
export async function payrollLines(
  viewer: Pick<ReportViewer, "scope">,
  locationId: string | null,
  from: string,
  to: string,
  runKind: RunKindFilter = "all",
): Promise<PayrollLine[]> {
  return getDb()
    .select({
      lineId: payRunLines._id,
      runId: payRuns._id,
      number: payRuns.number,
      kind: payRuns.kind,
      title: payRuns.title,
      periodStart: payRuns.periodStart,
      periodEnd: payRuns.periodEnd,
      payDay: payRuns.payDay,
      status: payRuns.status,
      employeeId: payRunLines.employeeId,
      employeeName: payRunLines.employeeName,
      employeeCode: payRunLines.employeeCode,
      departmentName: payRunLines.departmentName,
      locationId: payRunLines.locationId,
      gross: payRunLines.gross,
      deductions: payRunLines.deductions,
      net: payRunLines.net,
      employerCost: payRunLines.employerCost,
      paid: payRunLines.paid,
    })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        inArray(payRuns.status, [...POSTED_RUN_STATUSES]),
        eq(payRunLines.active, true),
        gte(payRuns.periodEnd, from),
        lte(payRuns.periodEnd, to),
        runKind === "all" ? undefined : eq(payRuns.kind, runKind),
        branchCondition(viewer.scope, locationId, payRunLines.locationId),
      ),
    )
    .orderBy(asc(payRuns.periodEnd), asc(payRuns.number), asc(payRunLines.position), asc(payRunLines._id));
}

/** The note that says which runs were read, when not all of them. */
export function runKindNotes(runKind: RunKindFilter): Array<{ key: string }> {
  return runKind === "all" ? [] : [{ key: `reports.notes.hrRunKind_${runKind}` }];
}

/** A department's name as a group key: the lines with none go together, last. */
export const departmentKey = (name: string | null) => (name ?? "").trim().toLocaleLowerCase();

type Sums = { people: Set<string>; runs: Set<string>; gross: number; deductions: number; net: number; employerCost: number; paid: number };

const emptySums = (): Sums => ({ people: new Set(), runs: new Set(), gross: 0, deductions: 0, net: 0, employerCost: 0, paid: 0 });

function add(sums: Sums, line: PayrollLine): void {
  sums.people.add(line.employeeId);
  sums.runs.add(line.runId);
  sums.gross += line.gross;
  sums.deductions += line.deductions;
  sums.net += line.net;
  sums.employerCost += line.employerCost;
  sums.paid += line.paid;
}

const MONEY_COLUMNS: ReportColumn[] = [
  { key: "grossPay", kind: "money" },
  { key: "payDeductions", kind: "money" },
  { key: "netPay", kind: "money" },
  { key: "employerCost", kind: "money" },
  { key: "payrollCost", kind: "money" },
  { key: "paid", kind: "money" },
  { key: "unpaidPay", kind: "money" },
];

/**
 * Gross pay, deductions, net pay and what the business paid on top, by pay
 * run, home branch, department or person. The total cost is gross pay plus
 * the business's own contributions; still to pay is net pay less what was
 * paid out.
 */
export const hrPayrollSummary = defineReport({
  key: "hr-payroll-summary",
  params: z.object({ groupBy: z.enum(["run", "location", "department", "employee"]).default("run"), runKind: RunKindParam }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const groupBy = input.params.groupBy;
    const lines = await payrollLines(viewer, input.locationId, from, to, input.params.runKind);
    // A bonus run says so, by its title (HRM2); without one in the period the columns are as before.
    const showKind = groupBy === "run" && lines.some((line) => line.kind !== "regular");
    const branches = await locationNames(lines.map((line) => line.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const groups = new Map<string, { first: PayrollLine; sums: Sums }>();
    for (const line of lines) {
      const key =
        groupBy === "run" ? line.runId : groupBy === "location" ? line.locationId : groupBy === "department" ? departmentKey(line.departmentName) : line.employeeId;
      const group = groups.get(key) ?? { first: line, sums: emptySums() };
      add(group.sums, line);
      groups.set(key, group);
    }
    const ordered = [...groups.entries()];
    if (groupBy === "location") ordered.sort(([, a], [, b]) => (branches.get(a.first.locationId) ?? "").localeCompare(branches.get(b.first.locationId) ?? ""));
    if (groupBy === "department") ordered.sort(([a, x], [b, y]) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0) || (x.first.departmentName ?? "").localeCompare(y.first.departmentName ?? ""));
    if (groupBy === "employee") ordered.sort(([, a], [, b]) => a.first.employeeName.localeCompare(b.first.employeeName) || a.first.employeeCode.localeCompare(b.first.employeeCode));

    const figures = (sums: Sums) => ({
      grossPay: money(sums.gross),
      payDeductions: money(sums.deductions),
      netPay: money(sums.net),
      employerCost: money(sums.employerCost),
      payrollCost: money(sums.gross + sums.employerCost),
      paid: money(sums.paid),
      unpaidPay: money(sums.net - sums.paid),
    });
    const rows: ReportRow[] = ordered.map(([key, { first, sums }]) => {
      if (groupBy === "run") {
        return {
          cells: {
            payRun: first.number,
            ...(showKind ? { runKind: `reports.values.hrRunKind_${first.kind}`, runTitle: first.title ?? "" } : {}),
            periodStart: first.periodStart,
            periodEnd: first.periodEnd,
            payDay: first.payDay,
            status: `reports.values.hrRun_${first.status}`,
            people: sums.people.size,
            ...figures(sums),
          },
          translate: showKind ? ["runKind", "status"] : ["status"],
          href: `/hr/payroll/${first.runId}`,
        };
      }
      if (groupBy === "employee") {
        return {
          cells: {
            employee: first.employeeName,
            employeeCode: first.employeeCode,
            branch: branches.get(first.locationId) ?? "",
            department: first.departmentName ?? "",
            payRuns: sums.runs.size,
            ...figures(sums),
          },
          href: `/hr/employees/${first.employeeId}`,
        };
      }
      if (groupBy === "department") {
        return {
          cells: { department: key === "" ? "reports.values.noDepartment" : (first.departmentName ?? ""), people: sums.people.size, ...figures(sums) },
          translate: key === "" ? ["department"] : undefined,
          style: key === "" ? "muted" : undefined,
        };
      }
      return { cells: { branch: branches.get(first.locationId) ?? "", people: sums.people.size, ...figures(sums) } };
    });

    const labelColumns: ReportColumn[] =
      groupBy === "run"
        ? [
            { key: "payRun", kind: "text" },
            ...(showKind
              ? [
                  { key: "runKind", kind: "text" as const },
                  { key: "runTitle", kind: "text" as const },
                ]
              : []),
            { key: "periodStart", kind: "day" },
            { key: "periodEnd", kind: "day" },
            { key: "payDay", kind: "day" },
            { key: "status", kind: "text" },
            { key: "people", kind: "number" },
          ]
        : groupBy === "employee"
          ? [
              { key: "employee", kind: "text" },
              { key: "employeeCode", kind: "text" },
              { key: "branch", kind: "text" },
              { key: "department", kind: "text" },
              { key: "payRuns", kind: "number" },
            ]
          : [
              { key: groupBy === "location" ? "branch" : "department", kind: "text" },
              { key: "people", kind: "number" },
            ];
    const all = emptySums();
    for (const line of lines) add(all, line);
    return {
      ...resultFrame("hr-payroll-summary", input, viewer, clock),
      columns: [...labelColumns, ...MONEY_COLUMNS],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { ...(groupBy === "employee" ? {} : { people: all.people.size }), ...figures(all) } : null,
      notes: [{ key: "reports.notes.hrPayrollSummary" }, ...runKindNotes(input.params.runKind)],
      totalRows: rows.length,
    };
  },
});
