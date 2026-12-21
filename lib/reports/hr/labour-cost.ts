import "server-only";

import { inArray } from "drizzle-orm";
import * as z from "zod";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { payRunItems } from "@/lib/pg/schema";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportRow } from "@/lib/reports/report-types";
import { departmentKey, payrollLines, RunKindParam, runKindNotes } from "@/lib/reports/hr/payroll-summary";

/**
 * What staff cost each month (docs/HRM_PLAN.md §4.16, W3-C), by home branch
 * or department: the gross pay of the posted pay runs whose period ends in
 * the month (payroll-summary.ts says which count), split into basic pay,
 * overtime, commission and the rest, plus what the business paid on top.
 * Hours and pay against sales day by day is hr-labour-vs-sales; this one is
 * the pay as it was booked.
 */

/** The earnings' kinds, by the column they add to; anything else an earning holds (an allowance, a one-off) is "other". */
const BASIC_KINDS = new Set(["basic", "unpaid_leave", "absence", "paid_leave", "holiday"]);
const OVERTIME_KINDS = new Set(["overtime"]);
const COMMISSION_KINDS = new Set(["commission", "bonus"]);

type Cost = { people: Set<string>; basicPay: number; overtimePay: number; commissionPay: number; otherPay: number; gross: number; employerCost: number };

const emptyCost = (): Cost => ({ people: new Set(), basicPay: 0, overtimePay: 0, commissionPay: 0, otherPay: 0, gross: 0, employerCost: 0 });

export const hrLabourCost = defineReport({
  key: "hr-labour-cost",
  params: z.object({ groupBy: z.enum(["location", "department"]).default("location"), runKind: RunKindParam }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const byDepartment = input.params.groupBy === "department";
    const lines = await payrollLines(viewer, input.locationId, from, to, input.params.runKind);
    const earnings = lines.length
      ? await getDb()
          .select({ payRunLineId: payRunItems.payRunLineId, section: payRunItems.section, kind: payRunItems.kind, amount: payRunItems.amount })
          .from(payRunItems)
          .where(inArray(payRunItems.payRunLineId, lines.map((line) => line.lineId)))
      : [];
    const earningsOf = new Map<string, typeof earnings>();
    for (const item of earnings) if (item.section === "earning") earningsOf.set(item.payRunLineId, [...(earningsOf.get(item.payRunLineId) ?? []), item]);
    const branches = await locationNames(lines.map((line) => line.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const groups = new Map<string, { month: string; label: string; none: boolean; cost: Cost }>();
    const all = emptyCost();
    for (const line of lines) {
      const month = line.periodEnd.slice(0, 7);
      const groupKey = byDepartment ? departmentKey(line.departmentName) : line.locationId;
      const key = `${month}|${groupKey}`;
      const label = byDepartment ? (groupKey === "" ? "reports.values.noDepartment" : (line.departmentName ?? "")) : (branches.get(line.locationId) ?? "");
      const group = groups.get(key) ?? { month, label, none: byDepartment && groupKey === "", cost: emptyCost() };
      for (const cost of [group.cost, all]) {
        cost.people.add(line.employeeId);
        cost.gross += line.gross;
        cost.employerCost += line.employerCost;
        let counted = 0;
        for (const item of earningsOf.get(line.lineId) ?? []) {
          if (BASIC_KINDS.has(item.kind)) cost.basicPay += item.amount;
          else if (OVERTIME_KINDS.has(item.kind)) cost.overtimePay += item.amount;
          else if (COMMISSION_KINDS.has(item.kind)) cost.commissionPay += item.amount;
          else continue;
          counted += item.amount;
        }
        // The rest of gross pay, so the four parts always add up to it.
        cost.otherPay += line.gross - counted;
      }
      groups.set(key, group);
    }
    const figures = (cost: Cost) => ({
      people: cost.people.size,
      basicPay: money(cost.basicPay),
      overtimePay: money(cost.overtimePay),
      commissionPay: money(cost.commissionPay),
      otherPay: money(cost.otherPay),
      grossPay: money(cost.gross),
      employerCost: money(cost.employerCost),
      payrollCost: money(cost.gross + cost.employerCost),
    });
    const column = byDepartment ? "department" : "branch";
    const rows: ReportRow[] = [...groups.values()]
      .sort((a, b) => a.month.localeCompare(b.month) || Number(a.none) - Number(b.none) || a.label.localeCompare(b.label))
      .map((group) => ({
        cells: { month: group.month, [column]: group.label, ...figures(group.cost) },
        translate: group.none ? [column] : undefined,
        style: group.none ? "muted" : undefined,
      }));
    return {
      ...resultFrame("hr-labour-cost", input, viewer, clock),
      columns: [
        { key: "month", kind: "month" },
        { key: column, kind: "text" },
        { key: "people", kind: "number" },
        { key: "basicPay", kind: "money" },
        { key: "overtimePay", kind: "money" },
        { key: "commissionPay", kind: "money" },
        { key: "otherPay", kind: "money" },
        { key: "grossPay", kind: "money" },
        { key: "employerCost", kind: "money" },
        { key: "payrollCost", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? figures(all) : null,
      notes: [{ key: "reports.notes.hrLabourCost" }, ...runKindNotes(input.params.runKind)],
      totalRows: rows.length,
    };
  },
});
