import { and, eq, inArray } from "drizzle-orm";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { EmploymentType, PayRunItemKind, PayRunWarning } from "@/lib/hr/hr-values";
import { lateDeduction, lateRuleExempt, lateValuesOn, type LateDay, type LateValueFacts } from "@/lib/hr/late-rules";
import type { PayRateLike } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { employeePayRates, employees, payRunItems, payRunLines } from "@/lib/pg/schema";
import { NO_PAY_STEP_LINES, nothingLoaded, type PayStepApply, type PayStepLine, type PayStepLoad } from "./types";

/**
 * Late and early deductions (docs/HRM2_PLAN.md §4.4, Q12, Q13): a pay step.
 * `calculatePay` runs it after the absence line, before overtime.
 *
 * Off (Settings → HR → Late and early deductions), on a bonus run, or for
 * someone whose department or employment type is exempt, it adds nothing.
 * On, it reads each day's late and early minutes past the grace from the
 * attendance rules for pay (`time.lateness`, forgiven days already out,
 * lib/hr/payable-time.ts), works the rule out (lib/hr/late-rules.ts), and:
 *
 * - with `autoApply`, adds a `late` line (and an `early` one with
 *   `includeEarly`), taken off earnings as the absence line is;
 * - without it (the default, Q12: in some countries the law forbids it), adds
 *   nothing and warns `late_deduction` / `early_deduction` with the amount, so
 *   the draft offers the line in one press, as it does for absences (P26). A
 *   line already typed into the draft for it stands instead, and silences the
 *   warning.
 */

/** The auto lines' names; the screens and the payslip word them by kind. */
export const LATE_ITEM_NAMES = { late: "Late", early: "Left early" } as const;
export type LateLineKind = keyof typeof LATE_ITEM_NAMES;
export const LATE_LINE_KINDS: readonly LateLineKind[] = ["late", "early"];

/** The warnings the draft words and offers a line for. */
export const LATE_WARNING_KINDS: Record<LateLineKind, string> = { late: "late_deduction", early: "early_deduction" };

/** Whether a line typed into a draft is a late or early deduction (an earning taken off, as an absence is). */
export function isLateLine(section: string, kind: string): kind is LateLineKind {
  return section === "earning" && (LATE_LINE_KINDS as readonly string[]).includes(kind);
}

/** One person's share of what `load` reads. */
export interface LateStepData {
  /** Their department or employment type keeps them out of the rule. */
  exempt: boolean;
  /** Their pay rates: a day's and a minute's pay are read from them. */
  rates: PayRateLike[];
  /** The late and early lines already typed into this draft. */
  typed: LateLineKind[];
}

/** Reads, once per pay run, what the step needs for everyone on it. */
export const load: PayStepLoad<LateStepData> = async (ctx) => {
  if (!hrFeatureOn(ctx.hr, "lateRule") || ctx.run.kind !== "regular" || ctx.employeeIds.length === 0) return nothingLoaded<LateStepData>();
  const ids = [...ctx.employeeIds];
  const [people, rates, typed] = await Promise.all([
    ctx.db.select({ _id: employees._id, departmentId: employees.departmentId, employmentType: employees.employmentType }).from(employees).where(inArray(employees._id, ids)),
    ctx.db
      .select({ employeeId: employeePayRates.employeeId, effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
      .from(employeePayRates)
      .where(inArray(employeePayRates.employeeId, ids)),
    ctx.db
      .select({ employeeId: payRunLines.employeeId, kind: payRunItems.kind })
      .from(payRunItems)
      .innerJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
      .where(and(eq(payRunLines.payRunId, ctx.run.id), eq(payRunItems.source, "manual"), inArray(payRunItems.kind, [...LATE_LINE_KINDS] as PayRunItemKind[]))),
  ]);
  const rule = ctx.hr.lateRule;
  const data = new Map<string, LateStepData>();
  for (const person of people) {
    data.set(person._id, { exempt: lateRuleExempt(rule, { departmentId: person.departmentId ?? null, employmentType: person.employmentType as EmploymentType }), rates: [], typed: [] });
  }
  for (const rate of rates) data.get(rate.employeeId)?.rates.push({ effectiveFrom: rate.effectiveFrom, payType: rate.payType, amount: rate.amount });
  for (const line of typed) {
    const own = data.get(line.employeeId);
    if (own && !own.typed.includes(line.kind as LateLineKind)) own.typed.push(line.kind as LateLineKind);
  }
  return data;
};

/** The lines the step adds to one person's pay, from what is already on it. Pure. */
export const apply: PayStepApply<LateStepData> = (ctx) => {
  const data = ctx.data;
  if (!data || data.exempt || ctx.runKind !== "regular" || !hrFeatureOn(ctx.hr, "lateRule")) return NO_PAY_STEP_LINES;
  const rule = ctx.hr.lateRule;
  const from = ctx.employee.hireDate > ctx.period.from ? ctx.employee.hireDate : ctx.period.from;
  const to = ctx.employee.endDate && ctx.employee.endDate < ctx.period.to ? ctx.employee.endDate : ctx.period.to;
  const lateness = (ctx.time.lateness ?? []).filter((day) => day.day >= from && day.day <= to);
  if (lateness.length === 0) return NO_PAY_STEP_LINES;
  const facts: LateValueFacts = { period: ctx.period, prorateBy: ctx.settings.prorateBy, workDays: ctx.employee.workDays, weeklyHours: ctx.settings.weeklyHours, rates: data.rates };
  const valueOn = (day: string) => lateValuesOn(day, facts);
  const items: PayStepLine[] = [];
  const warnings: PayRunWarning[] = [];
  for (const kind of LATE_LINE_KINDS) {
    if (kind === "early" && !rule.includeEarly) continue;
    if (data.typed.includes(kind)) continue;
    const days: LateDay[] = lateness.map((day) => ({ day: day.day, minutes: kind === "late" ? day.lateMinutes : day.earlyMinutes }));
    const result = lateDeduction(rule, days, valueOn);
    const amount = quantizeToCurrency(result.amount, ctx.currency);
    if (amount <= 0) continue;
    if (rule.autoApply) {
      items.push({ section: "earning", kind, name: LATE_ITEM_NAMES[kind], quantity: result.quantity, rate: result.rate, amount: -amount });
    } else {
      warnings.push({
        kind: LATE_WARNING_KINDS[kind],
        employeeId: ctx.employee.id,
        params: { days: result.lateDays, amount, quantity: result.daysTaken ?? result.chargedDays },
      });
    }
  }
  return items.length || warnings.length ? { items, warnings } : NO_PAY_STEP_LINES;
};
