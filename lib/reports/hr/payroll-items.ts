import "server-only";

import { asc, inArray } from "drizzle-orm";
import * as z from "zod";
import { PAY_ITEM_NAMES } from "@/lib/hr/pay-calc";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { payRunItems } from "@/lib/pg/schema";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { payrollLines, RunKindParam, runKindNotes } from "@/lib/reports/hr/payroll-summary";

/**
 * The payslip lines added up by what they are (docs/HRM_PLAN.md §4.16,
 * W3-C): the earnings, the deductions or the business's own contributions
 * of the posted pay runs in the period (payroll-summary.ts says which runs
 * and lines count). A line the pay run worked out (basic pay, overtime,
 * commission…) counts by its kind, in the reader's words; a line someone
 * named (an allowance, a pension, a bonus) counts by its name, so "Pension"
 * on everyone's pay is one row. Advances taken back are one row too.
 *
 * HRM2's lines the pay run works out (late and early, income tax, the
 * provident fund, gratuity) count by their kind as the built-in ones do;
 * variable pay, a festival bonus, arrears and claims paid back keep their names.
 */

/** HRM2's worked-out lines, counted by kind whatever they were named. */
const HRM2_KINDS = new Set(["late", "early", "tax", "pf_employee", "pf_employer", "pf_payout", "gratuity", "gratuity_provision"]);

/** The built-in lines by the English name the pay run gave them. */
const AUTO_KEYS = new Map<string, string>(Object.entries(PAY_ITEM_NAMES).map(([key, name]) => [name, key]));

/** A line's row: a built-in kind, or the name someone gave it (folded, so "pension" and "Pension" are one). */
export function payItemGroup(item: { kind: string; name: string; source: string }): { key: string; label: string; builtIn: boolean } {
  if (item.kind === "advance_recovery") return { key: "auto:advance_recovery", label: "reports.values.hrItem_advance_recovery", builtIn: true };
  if (HRM2_KINDS.has(item.kind)) return { key: `auto:${item.kind}`, label: `reports.values.hrItem_${item.kind}`, builtIn: true };
  const builtIn = item.source === "auto" ? AUTO_KEYS.get(item.name) : undefined;
  if (builtIn) return { key: `auto:${builtIn}`, label: `reports.values.hrItem_${builtIn}`, builtIn: true };
  const name = item.name.trim();
  return { key: `name:${name.toLocaleLowerCase()}`, label: name, builtIn: false };
}

export const hrPayrollItems = defineReport({
  key: "hr-payroll-items",
  params: z.object({ section: z.enum(["earning", "deduction", "employer"]).default("earning"), runKind: RunKindParam }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const section = input.params.section;
    const lines = await payrollLines(viewer, input.locationId, from, to, input.params.runKind);
    const employeeOf = new Map(lines.map((line) => [line.lineId, line.employeeId]));
    const items = lines.length
      ? await getDb()
          .select({ payRunLineId: payRunItems.payRunLineId, section: payRunItems.section, kind: payRunItems.kind, name: payRunItems.name, source: payRunItems.source, amount: payRunItems.amount })
          .from(payRunItems)
          .where(inArray(payRunItems.payRunLineId, [...employeeOf.keys()]))
          .orderBy(asc(payRunItems.position), asc(payRunItems._id))
      : [];
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const groups = new Map<string, { label: string; builtIn: boolean; first: number; people: Set<string>; lines: number; amount: number }>();
    let order = 0;
    for (const item of items) {
      if (item.section !== section) continue;
      const { key, label, builtIn } = payItemGroup(item);
      const group = groups.get(key) ?? { label, builtIn, first: (order += 1), people: new Set<string>(), lines: 0, amount: 0 };
      group.people.add(employeeOf.get(item.payRunLineId)!);
      group.lines += 1;
      group.amount += item.amount;
      groups.set(key, group);
    }
    // The built-in lines first, in the order a payslip shows them; then the named ones, biggest first.
    const ordered = [...groups.values()].sort(
      (a, b) => Number(b.builtIn) - Number(a.builtIn) || (a.builtIn ? a.first - b.first : Math.abs(b.amount) - Math.abs(a.amount) || a.label.localeCompare(b.label)),
    );
    const rows: ReportRow[] = ordered.map((group) => ({
      cells: { payItem: group.label, people: group.people.size, lines: group.lines, amount: money(group.amount) },
      translate: group.builtIn ? ["payItem"] : undefined,
    }));
    const people = new Set(ordered.flatMap((group) => [...group.people]));
    return {
      ...resultFrame("hr-payroll-items", input, viewer, clock),
      columns: [
        { key: "payItem", kind: "text" },
        { key: "people", kind: "number" },
        { key: "lines", kind: "number" },
        { key: "amount", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { people: people.size, lines: ordered.reduce((sum, group) => sum + group.lines, 0), amount: money(ordered.reduce((sum, group) => sum + group.amount, 0)) } : null,
      notes: [{ key: `reports.notes.hrPayrollItems_${section}` }, ...runKindNotes(input.params.runKind)],
      totalRows: rows.length,
    };
  },
});
