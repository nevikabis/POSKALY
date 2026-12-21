import { addMonthsToDay } from "@/lib/hr/leave-rules";
import { monthlyStandardHours } from "@/lib/hr/hr-time";
import type { BonusBasis, EmploymentType, HrAppliesTo, PayItemCalc, PayItemSection, PayType, ProbationStatus } from "@/lib/hr/hr-values";
import type { PayCalcAdvance, PayCalcInput, PayCalcManual, PayCalcResult, PayCalcSettings, PayItemDraft, PayStepsData } from "@/lib/hr/pay-calc";
import { itemActiveOn, rateOn, type PayRateLike } from "@/lib/hr/pay-rules";
import * as pfStep from "@/lib/hr/pay-steps/pf";
import * as taxStep from "@/lib/hr/pay-steps/tax";
import type { PayStepApply } from "@/lib/hr/pay-steps/types";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * Festival bonuses (docs/HRM2_PLAN.md §4.5, E2, Q14, Q15) as pure functions:
 * who a bonus is for and why someone is left out, how much each person gets,
 * and one person's pay on a bonus run. lib/hr/bonus.ts reads the facts and
 * the preview screen, the bonus run and the tests read the same answers.
 *
 *   basic     the rate on the pay day: a monthly rate as it is, a daily one
 *             × the month's standard days, an hourly one × its standard hours
 *   gross     basic + the regular earnings held on the pay day (fixed in full,
 *             a percent of basic, then a percent of gross on those)
 *   amount    a percent of basic or gross, or a fixed sum; × min(1, months of
 *             service ÷ 12) when the template prorates by service
 *
 * A bonus run pays only the bonus (Q14): no hours, no commission, no regular
 * lines. The provident fund and income tax steps run on it as on any run (they
 * see `runKind: "bonus"`); advances are taken back only when the template says.
 *
 * Client-safe.
 */

/** What a template or a bonus run's form says (`hr_bonus_templates`). */
export interface BonusRules {
  basis: BonusBasis;
  /** A percent for the percent bases, money for `fixed`. */
  value: number;
  minServiceMonths: number;
  prorateByService: boolean;
  includeProbation: boolean;
  /** Empty: every employment type. */
  employmentTypes: readonly EmploymentType[];
  appliesTo: HrAppliesTo;
}

/** A regular pay line as the bonus reads it (`employee_pay_items`). */
export interface BonusPayItem {
  section: PayItemSection;
  calc: PayItemCalc;
  value: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

/** One person as the bonus rules need them. */
export interface BonusPerson {
  id: string;
  status: "active" | "ended";
  hireDate: string;
  endDate: string | null;
  employmentType: EmploymentType;
  departmentId: string | null;
  jobTitle: string | null;
  /** Their login's roles, main and extra; none without a login. */
  roleIds: readonly string[];
  probationStatus: ProbationStatus;
  workDays: readonly number[];
  rates: readonly PayRateLike[];
  items: readonly BonusPayItem[];
}

/** Why someone gets no bonus, in the order the rules look. */
export const BONUS_EXCLUSIONS = ["not_started", "ended", "not_in_group", "employment_type", "probation", "service", "no_rate", "zero"] as const;
export type BonusExclusion = (typeof BONUS_EXCLUSIONS)[number];

export interface BonusAssessment {
  eligible: boolean;
  /** Why not; null when they qualify. */
  reason: BonusExclusion | null;
  /** Whole months from the hire day to the pay day. */
  serviceMonths: number;
  payType: PayType | null;
  /** The month's basic pay and gross pay on the pay day; 0 without a rate. */
  basic: number;
  gross: number;
  /** The share of a full bonus their service earns (1 unless prorated). */
  factor: number;
  amount: number;
}

export interface BonusContext {
  payDay: string;
  currency: string;
  /** A full-time week's hours (Settings → HR), for an hourly rate's month. */
  weeklyHours: number;
  /** Probation is switched on (Settings → HR): only then does someone on probation count as such. */
  probationOn: boolean;
}

/** Whole months from `from` to `to` (a month counts once its same day comes round); 0 when `to` is earlier. */
export function serviceMonths(from: string, to: string): number {
  if (to < from) return 0;
  let months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
  while (months > 0 && addMonthsToDay(from, months) > to) months -= 1;
  return Math.max(0, months);
}

/** A month's basic pay from the rate on a day: monthly as it is, daily × the month's standard days, hourly × its standard hours. */
export function monthlyBasicOf(rate: Pick<PayRateLike, "payType" | "amount">, options: { weeklyHours: number; workDaysPerWeek: number }): number {
  if (rate.payType === "monthly") return rate.amount;
  if (rate.payType === "daily") return (rate.amount * options.workDaysPerWeek * 52) / 12;
  return rate.amount * monthlyStandardHours(options.weeklyHours);
}

/** A month's gross pay on a day: basic and the regular earnings held that day (§4.7 step 7 for a whole month). */
export function monthlyGrossOf(basic: number, items: readonly BonusPayItem[], day: string, currency: string): number {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const earnings = items.filter((item) => item.section === "earning" && itemActiveOn(item, day));
  let gross = q(basic);
  for (const item of earnings.filter((entry) => entry.calc !== "percent_of_gross")) {
    gross += q(item.calc === "fixed" ? item.value : (basic * item.value) / 100);
  }
  const before = gross;
  for (const item of earnings.filter((entry) => entry.calc === "percent_of_gross")) gross += q((before * item.value) / 100);
  return q(gross);
}

/** Whether a person is in an `applies_to` group: everyone, or one of the departments, job titles, roles or people named. */
export function appliesToPerson(appliesTo: HrAppliesTo | null | undefined, person: Pick<BonusPerson, "id" | "departmentId" | "jobTitle" | "roleIds">): boolean {
  if (!appliesTo || appliesTo.everyone) return true;
  const title = person.jobTitle?.trim().toLowerCase() ?? "";
  return (
    (appliesTo.employeeIds ?? []).includes(person.id) ||
    (person.departmentId !== null && (appliesTo.departmentIds ?? []).includes(person.departmentId)) ||
    (title !== "" && (appliesTo.jobTitles ?? []).some((entry) => entry.trim().toLowerCase() === title)) ||
    person.roleIds.some((roleId) => (appliesTo.roleIds ?? []).includes(roleId))
  );
}

/** Whether someone is on probation on a day, when probation is switched on (§4.10). */
export function onProbation(person: Pick<BonusPerson, "probationStatus">, probationOn: boolean): boolean {
  return probationOn && (person.probationStatus === "on_probation" || person.probationStatus === "extended");
}

/** Who a bonus is for, how much, and why not (§4.5). */
export function assessBonus(rules: BonusRules, person: BonusPerson, context: BonusContext): BonusAssessment {
  const q = (value: number) => quantizeToCurrency(value, context.currency);
  const months = serviceMonths(person.hireDate, context.payDay);
  const rate = rateOn(person.rates, context.payDay);
  const basic = rate ? q(monthlyBasicOf(rate, { weeklyHours: context.weeklyHours, workDaysPerWeek: person.workDays.length })) : 0;
  const gross = rate ? monthlyGrossOf(basic, person.items, context.payDay, context.currency) : 0;
  const factor = rules.prorateByService ? Math.min(1, months / 12) : 1;
  const base = rules.basis === "fixed" ? rules.value : ((rules.basis === "percent_basic" ? basic : gross) * rules.value) / 100;
  const amount = q(base * factor);
  const result = (reason: BonusExclusion | null): BonusAssessment => ({
    eligible: reason === null,
    reason,
    serviceMonths: months,
    payType: rate?.payType ?? null,
    basic,
    gross,
    factor,
    amount: reason === null ? amount : 0,
  });
  if (person.hireDate > context.payDay) return result("not_started");
  if ((person.status === "ended" && !person.endDate) || (person.endDate !== null && person.endDate < context.payDay)) return result("ended");
  if (!appliesToPerson(rules.appliesTo, person)) return result("not_in_group");
  if (rules.employmentTypes.length > 0 && !rules.employmentTypes.includes(person.employmentType)) return result("employment_type");
  if (!rules.includeProbation && onProbation(person, context.probationOn)) return result("probation");
  if (months < rules.minServiceMonths) return result("service");
  if (rules.basis !== "fixed" && !rate) return result("no_rate");
  if (amount <= 0) return result("zero");
  return result(null);
}

/** A bonus run's key on a pay line (Q15): one person once per bonus run, beside their monthly run of the same month. */
export function bonusPeriodKey(runNumber: string): string {
  return `bonus:${runNumber}`;
}

/** A bonus run's one-day period: its pay day, so its journal is dated then and a closed month refuses it. */
export function bonusPeriodOf(payDay: string): { from: string; to: string } {
  return { from: payDay, to: payDay };
}

// ---------------------------------------------------------------------------
// One person's pay on a bonus run

/** The bonus line itself, as the run keeps it (`pay_run_items`, kind `festival_bonus`). */
export interface BonusLineInput {
  name: string;
  amount: number;
  accountId: string | null;
}

export interface BonusPayInput {
  currency: string;
  /** The bonus run's one-day period. */
  period: { from: string; to: string };
  settings: PayCalcSettings;
  employee: PayCalcInput["employee"];
  /** The rate on the pay day, shown on the line (`pay_type`, `base_amount`). */
  rate: Pick<PayRateLike, "payType" | "amount"> | null;
  bonus: BonusLineInput;
  /** Lines typed into the draft; they stay. */
  manual?: readonly PayCalcManual[];
  /** Open advances; taken back only when the template says (Q14). */
  advances?: readonly PayCalcAdvance[];
  defaultExpenseAccountId?: string | null;
  hr: HrSettings;
  steps?: Pick<PayStepsData, "pf" | "tax">;
}

const NO_TIME = Object.freeze({ days: [], absentDays: [], missingOut: 0, unconfirmed: 0, unapproved: 0 });
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/**
 * One person's pay on a bonus run: the bonus, any lines typed in, the
 * provident fund and income tax (their steps, `runKind: "bonus"`), then
 * advances when asked, never past net pay of 0. Shaped as `calculatePay`'s
 * result so the pay run writes it the same way.
 */
export function calculateBonusPay(input: BonusPayInput): PayCalcResult {
  const { currency } = input;
  const q = (value: number) => quantizeToCurrency(value, currency);
  const items: PayItemDraft[] = [];
  const warnings: PayCalcResult["warnings"] = [];
  const add = (item: Partial<PayItemDraft> & Pick<PayItemDraft, "section" | "kind" | "name" | "amount">) => {
    const amount = q(item.amount);
    if (amount === 0 && item.source !== "manual") return;
    items.push({ quantity: null, rate: null, accountId: null, advanceId: null, oneOffId: null, source: "auto", ...item, amount });
  };
  const runStep = <T>(apply: PayStepApply<T>, data: T | undefined) => {
    const result = apply(
      { period: input.period, currency, runKind: "bonus", hr: input.hr, settings: input.settings, employee: input.employee, time: NO_TIME, data },
      items,
    );
    for (const line of result.items) {
      add({ section: line.section, kind: line.kind, name: line.name, quantity: line.quantity ?? null, rate: line.rate ?? null, amount: line.amount, accountId: line.accountId ?? null, oneOffId: line.oneOffId ?? null });
    }
    warnings.push(...result.warnings);
  };

  add({ section: "earning", kind: "festival_bonus", name: input.bonus.name, amount: input.bonus.amount, accountId: input.bonus.accountId });
  for (const line of input.manual ?? []) {
    add({ section: line.section, kind: line.kind, name: line.name, quantity: line.quantity ?? null, rate: line.rate ?? null, amount: line.amount, accountId: line.accountId ?? null, source: "manual" });
  }
  runStep(pfStep.apply, input.steps?.pf);
  runStep(taxStep.apply, input.steps?.tax);

  const gross = sum(items.filter((item) => item.section === "earning").map((item) => item.amount));
  const kept = sum(items.filter((item) => item.section === "deduction").map((item) => item.amount));
  const before = q(gross - kept);
  if (before < 0) warnings.push({ kind: "net_negative", employeeId: input.employee.id, params: { amount: before } });
  let available = Math.max(0, before);
  for (const advance of input.advances ?? []) {
    const wanted = q(advance.recovery === "next_run" ? advance.balance : advance.recovery === "per_run" ? Math.min(advance.perRunAmount ?? 0, advance.balance) : 0);
    if (wanted <= 0) continue;
    const taken = q(Math.min(wanted, available));
    if (taken > 0) {
      add({ section: "deduction", kind: "advance_recovery", name: `Advance ${advance.number}`, amount: taken, advanceId: advance.id });
      available = q(available - taken);
    }
    if (taken < wanted) warnings.push({ kind: "advance_short", employeeId: input.employee.id, params: { number: advance.number, left: q(wanted - taken) } });
  }
  for (const item of items) {
    if (item.section !== "deduction" && !item.accountId) item.accountId = input.defaultExpenseAccountId ?? null;
  }
  const total = (section: PayItemSection) => q(sum(items.filter((item) => item.section === section).map((item) => item.amount)));
  const grossTotal = total("earning");
  const deductions = total("deduction");
  return {
    payType: input.rate?.payType ?? "monthly",
    baseAmount: input.rate?.amount ?? 0,
    daysInPeriod: 0,
    daysPaid: 0,
    workedMinutes: 0,
    overtimeMinutes: 0,
    holidayMinutes: 0,
    unpaidLeaveDays: 0,
    absentDays: 0,
    items,
    gross: grossTotal,
    deductions,
    net: q(grossTotal - deductions),
    employerCost: total("employer"),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// One line for the chosen people of a monthly draft (§4.5, last point)

/** How a line given to several people is worked out: the same money each, or a percent of each one's basic pay on the draft. */
export const BULK_LINE_BASES = ["fixed", "percent_basic"] as const;
export type BulkLineBasis = (typeof BULK_LINE_BASES)[number];

/** The kinds of payslip line that make up basic pay on a draft (as `calculatePay`'s percent lines read it). */
const BASIC_KINDS: ReadonlySet<string> = new Set(["basic", "unpaid_leave", "absence", "late", "early"]);

/** One person's basic pay on a draft, from its lines. */
export function draftBasicOf(items: ReadonlyArray<{ kind: string; amount: number }>, currency: string): number {
  return quantizeToCurrency(sum(items.filter((item) => BASIC_KINDS.has(item.kind)).map((item) => item.amount)), currency);
}

/** What one person gets from a line given to several: the amount, or the percent of their basic pay. */
export function bulkLineAmount(basis: BulkLineBasis, value: number, basic: number, currency: string): number {
  return quantizeToCurrency(basis === "fixed" ? value : (basic * value) / 100, currency);
}
