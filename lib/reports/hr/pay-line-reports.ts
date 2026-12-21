import "server-only";

import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import * as z from "zod";
import type { PayItemSection, PayRunItemKind } from "@/lib/hr/hr-values";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employees, hrVariablePayEntries, hrVariablePayTypes, payRunItems } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportResult, ReportRow } from "@/lib/reports/report-types";
import { payrollLines, RunKindParam, runKindNotes, type PayrollLine } from "@/lib/reports/hr/payroll-summary";

/**
 * The HRM2 reports read off the payslips (docs/HRM2_PLAN.md §4.21): the late
 * and early deductions, variable pay and the income tax kept back, on the
 * pay runs that reached the books (payroll-summary.ts says which runs and
 * lines count, and at which branch). Every figure is pay: the catalogue opens
 * them only with `hr.view_pay` too, each while its own switch is on.
 */

interface PayLineItem {
  payRunLineId: string;
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  quantity: number | null;
  amount: number;
}

/** The lines of some kinds on these payslips, in payslip order. */
async function itemsOf(lines: readonly PayrollLine[], kinds: readonly PayRunItemKind[]): Promise<PayLineItem[]> {
  if (lines.length === 0) return [];
  return getDb()
    .select({
      payRunLineId: payRunItems.payRunLineId,
      section: payRunItems.section,
      kind: payRunItems.kind,
      name: payRunItems.name,
      quantity: payRunItems.quantity,
      amount: payRunItems.amount,
    })
    .from(payRunItems)
    .where(and(inArray(payRunItems.payRunLineId, lines.map((line) => line.lineId)), inArray(payRunItems.kind, [...kinds])))
    .orderBy(asc(payRunItems.position), asc(payRunItems._id));
}

const byPerson = (a: Pick<PayrollLine, "employeeName" | "employeeCode">, b: Pick<PayrollLine, "employeeName" | "employeeCode">) =>
  a.employeeName.localeCompare(b.employeeName) || a.employeeCode.localeCompare(b.employeeCode);

// ---------------------------------------------------------------------------
// Late and early deductions (§4.4)

type LateSums = { people: Set<string>; runs: Set<string>; late: number; early: number };

/**
 * What the late rule took off pay: the late and early lines of the monthly
 * runs, worked out or added from the draft's warning. They are earnings
 * taken off (as an absence is), so a deduction reads as the amount kept.
 */
export const hrLateDeductions = defineReport({
  key: "hr-late-deductions",
  params: z.object({ groupBy: z.enum(["employee", "run"]).default("employee") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const byRun = input.params.groupBy === "run";
    const lines = await payrollLines(viewer, input.locationId, from, to, "regular");
    const items = await itemsOf(lines, ["late", "early"]);
    const lineOf = new Map(lines.map((line) => [line.lineId, line]));
    const branches = await locationNames(lines.map((line) => line.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const groups = new Map<string, { first: PayrollLine; sums: LateSums }>();
    const all: LateSums = { people: new Set(), runs: new Set(), late: 0, early: 0 };
    for (const item of items) {
      const line = lineOf.get(item.payRunLineId)!;
      const taken = item.section === "earning" ? -item.amount : item.amount;
      const key = byRun ? line.runId : line.employeeId;
      const group = groups.get(key) ?? { first: line, sums: { people: new Set(), runs: new Set(), late: 0, early: 0 } };
      for (const sums of [group.sums, all]) {
        sums.people.add(line.employeeId);
        sums.runs.add(line.runId);
        if (item.kind === "late") sums.late += taken;
        else sums.early += taken;
      }
      groups.set(key, group);
    }
    const figures = (sums: LateSums) => ({ lateDeduction: money(sums.late), earlyDeduction: money(sums.early), takenOff: money(sums.late + sums.early) });
    const ordered = [...groups.values()].sort((a, b) =>
      byRun ? a.first.periodEnd.localeCompare(b.first.periodEnd) || a.first.number.localeCompare(b.first.number) : byPerson(a.first, b.first),
    );
    const rows: ReportRow[] = ordered.map(({ first, sums }): ReportRow =>
      byRun
        ? {
            cells: { payRun: first.number, periodStart: first.periodStart, periodEnd: first.periodEnd, people: sums.people.size, ...figures(sums) },
            href: `/hr/payroll/${first.runId}`,
          }
        : {
            cells: {
              employee: first.employeeName,
              employeeCode: first.employeeCode,
              branch: branches.get(first.locationId) ?? "",
              department: first.departmentName ?? "",
              payRuns: sums.runs.size,
              ...figures(sums),
            },
            href: `/hr/employees/${first.employeeId}`,
          },
    );
    const labels: ReportColumn[] = byRun
      ? [
          { key: "payRun", kind: "text" },
          { key: "periodStart", kind: "day" },
          { key: "periodEnd", kind: "day" },
          { key: "people", kind: "number" },
        ]
      : [
          { key: "employee", kind: "text" },
          { key: "employeeCode", kind: "text" },
          { key: "branch", kind: "text" },
          { key: "department", kind: "text" },
          { key: "payRuns", kind: "number" },
        ];
    return {
      ...resultFrame("hr-late-deductions", input, viewer, clock),
      columns: [...labels, { key: "lateDeduction", kind: "money" }, { key: "earlyDeduction", kind: "money" }, { key: "takenOff", kind: "money" }],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { ...(byRun ? { people: all.people.size } : { payRuns: all.runs.size }), ...figures(all) } : null,
      notes: [{ key: "reports.notes.hrLateDeductions" }],
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Variable pay (§4.6)

type VariableSums = { people: Set<string>; lines: number; quantity: number | null; earned: number; deducted: number; waiting: number };

const emptyVariable = (): VariableSums => ({ people: new Set(), lines: 0, quantity: null, earned: 0, deducted: 0, waiting: 0 });

/**
 * Variable pay by type or by person: what the posted runs paid (an earning)
 * or took off (a deduction), and what is still waiting for a run: amounts
 * given by hand or by CSV for days in the period, not taken into a run yet.
 * A type counts by the name its payslip line carries; a waiting amount counts
 * at the person's home branch, where their pay posts.
 */
export const hrVariablePay = defineReport({
  key: "hr-variable-pay",
  params: z.object({ groupBy: z.enum(["type", "employee"]).default("type") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const byType = input.params.groupBy === "type";
    const lines = await payrollLines(viewer, input.locationId, from, to);
    const [items, waiting] = await Promise.all([
      itemsOf(lines, ["variable"]),
      getDb()
        .select({
          employeeId: hrVariablePayEntries.employeeId,
          quantity: hrVariablePayEntries.quantity,
          amount: hrVariablePayEntries.amount,
          name: hrVariablePayTypes.name,
          section: hrVariablePayTypes.section,
          employeeName: employees.name,
          employeeCode: employees.code,
          homeLocationId: employees.homeLocationId,
        })
        .from(hrVariablePayEntries)
        .innerJoin(hrVariablePayTypes, eq(hrVariablePayTypes._id, hrVariablePayEntries.typeId))
        .innerJoin(employees, eq(employees._id, hrVariablePayEntries.employeeId))
        .where(
          and(
            eq(hrVariablePayEntries.status, "pending"),
            gte(hrVariablePayEntries.day, from),
            lte(hrVariablePayEntries.day, to),
            branchCondition(viewer.scope, input.locationId, employees.homeLocationId),
          ),
        ),
    ]);
    const lineOf = new Map(lines.map((line) => [line.lineId, line]));
    const branches = await locationNames([...lines.map((line) => line.locationId), ...waiting.map((entry) => entry.homeLocationId)]);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    type Group = { label: string; section: PayItemSection; employeeCode: string; employeeId: string; locationId: string; sums: VariableSums };
    const groups = new Map<string, Group>();
    const all = emptyVariable();
    const add = (
      fact: { employeeId: string; employeeName: string; employeeCode: string; locationId: string; name: string; section: PayItemSection; quantity: number | null },
      amount: { paid?: number; waiting?: number },
    ) => {
      const name = fact.name.trim();
      const key = byType ? `${fact.section}:${name.toLocaleLowerCase()}` : fact.employeeId;
      const group = groups.get(key) ?? {
        label: byType ? name : fact.employeeName,
        section: fact.section,
        employeeCode: fact.employeeCode,
        employeeId: fact.employeeId,
        locationId: fact.locationId,
        sums: emptyVariable(),
      };
      for (const sums of [group.sums, all]) {
        sums.people.add(fact.employeeId);
        if (amount.paid !== undefined) {
          sums.lines += 1;
          if (fact.quantity !== null) sums.quantity = (sums.quantity ?? 0) + fact.quantity;
          if (fact.section === "deduction") sums.deducted += amount.paid;
          else sums.earned += amount.paid;
        }
        sums.waiting += (fact.section === "deduction" ? -1 : 1) * (amount.waiting ?? 0);
      }
      groups.set(key, group);
    };
    for (const item of items) {
      const line = lineOf.get(item.payRunLineId)!;
      add({ ...line, locationId: line.locationId, name: item.name, section: item.section, quantity: item.quantity }, { paid: item.amount });
    }
    for (const entry of waiting) {
      add({ ...entry, locationId: entry.homeLocationId, quantity: null }, { waiting: entry.amount });
    }

    const quantity = (sums: VariableSums) => (sums.quantity === null ? null : Math.round(sums.quantity * 100) / 100);
    const ordered = [...groups.values()].sort((a, b) =>
      byType ? (a.section === b.section ? 0 : a.section === "earning" ? -1 : 1) || a.label.localeCompare(b.label) : a.label.localeCompare(b.label) || a.employeeCode.localeCompare(b.employeeCode),
    );
    const rows: ReportRow[] = ordered.map((group): ReportRow =>
      byType
        ? {
            cells: {
              payItem: group.label,
              section: `reports.values.hrSection_${group.section}`,
              people: group.sums.people.size,
              lines: group.sums.lines,
              quantity: quantity(group.sums),
              amount: money(group.section === "deduction" ? group.sums.deducted : group.sums.earned),
              variableWaiting: money(Math.abs(group.sums.waiting)),
            },
            translate: ["section"],
          }
        : {
            cells: {
              employee: group.label,
              employeeCode: group.employeeCode,
              branch: branches.get(group.locationId) ?? "",
              paid: money(group.sums.earned),
              takenOff: money(group.sums.deducted),
              variableWaiting: money(group.sums.waiting),
            },
            href: `/hr/employees/${group.employeeId}`,
          },
    );
    return {
      ...resultFrame("hr-variable-pay", input, viewer, clock),
      columns: byType
        ? [
            { key: "payItem", kind: "text" },
            { key: "section", kind: "text" },
            { key: "people", kind: "number" },
            { key: "lines", kind: "number" },
            { key: "quantity", kind: "number" },
            { key: "amount", kind: "money" },
            { key: "variableWaiting", kind: "money" },
          ]
        : [
            { key: "employee", kind: "text" },
            { key: "employeeCode", kind: "text" },
            { key: "branch", kind: "text" },
            { key: "paid", kind: "money" },
            { key: "takenOff", kind: "money" },
            { key: "variableWaiting", kind: "money" },
          ],
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? byType
          ? { people: all.people.size, lines: all.lines }
          : { paid: money(all.earned), takenOff: money(all.deducted), variableWaiting: money(all.waiting) }
        : null,
      notes: [{ key: "reports.notes.hrVariablePay" }],
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Income tax withheld (§4.7)

type TaxSums = { people: Set<string>; runs: Set<string>; lineIds: Set<string>; gross: number; tax: number };

/**
 * The income tax the posted runs kept back, by person or by the month of each
 * run's last day, with the gross pay of the payslips it was kept from. Each
 * person's yearly certificate is on their Pay tab (it reads the same lines).
 */
export const hrTaxWithheld = defineReport({
  key: "hr-tax-withheld",
  params: z.object({ groupBy: z.enum(["employee", "month"]).default("employee"), runKind: RunKindParam }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const byMonth = input.params.groupBy === "month";
    const lines = await payrollLines(viewer, input.locationId, from, to, input.params.runKind);
    const items = (await itemsOf(lines, ["tax"])).filter((item) => item.section === "deduction");
    const lineOf = new Map(lines.map((line) => [line.lineId, line]));
    const branches = await locationNames(lines.map((line) => line.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const empty = (): TaxSums => ({ people: new Set(), runs: new Set(), lineIds: new Set(), gross: 0, tax: 0 });
    const groups = new Map<string, { first: PayrollLine; sums: TaxSums }>();
    const all = empty();
    for (const item of items) {
      const line = lineOf.get(item.payRunLineId)!;
      const key = byMonth ? line.periodEnd.slice(0, 7) : line.employeeId;
      const group = groups.get(key) ?? { first: line, sums: empty() };
      for (const sums of [group.sums, all]) {
        sums.people.add(line.employeeId);
        sums.runs.add(line.runId);
        // A payslip's gross pay counts once, however many tax lines it holds.
        if (!sums.lineIds.has(line.lineId)) sums.gross += line.gross;
        sums.lineIds.add(line.lineId);
        sums.tax += item.amount;
      }
      groups.set(key, group);
    }
    const ordered = [...groups.entries()].sort(([a, x], [b, y]) => (byMonth ? a.localeCompare(b) : byPerson(x.first, y.first)));
    const rows: ReportRow[] = ordered.map(([key, { first, sums }]): ReportRow =>
      byMonth
        ? { cells: { month: key, people: sums.people.size, grossPay: money(sums.gross), taxWithheld: money(sums.tax) } }
        : {
            cells: {
              employee: first.employeeName,
              employeeCode: first.employeeCode,
              branch: branches.get(first.locationId) ?? "",
              payRuns: sums.runs.size,
              grossPay: money(sums.gross),
              taxWithheld: money(sums.tax),
            },
            href: `/hr/employees/${first.employeeId}`,
          },
    );
    return {
      ...resultFrame("hr-tax-withheld", input, viewer, clock),
      columns: byMonth
        ? [
            { key: "month", kind: "month" },
            { key: "people", kind: "number" },
            { key: "grossPay", kind: "money" },
            { key: "taxWithheld", kind: "money" },
          ]
        : [
            { key: "employee", kind: "text" },
            { key: "employeeCode", kind: "text" },
            { key: "branch", kind: "text" },
            { key: "payRuns", kind: "number" },
            { key: "grossPay", kind: "money" },
            { key: "taxWithheld", kind: "money" },
          ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { ...(byMonth ? { people: all.people.size } : { payRuns: all.runs.size }), grossPay: money(all.gross), taxWithheld: money(all.tax) } : null,
      notes: [{ key: "reports.notes.hrTaxWithheld" }, ...runKindNotes(input.params.runKind)],
      totalRows: rows.length,
    };
  },
});
