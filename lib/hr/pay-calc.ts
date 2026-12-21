import { addDays, addMonths } from "@/lib/dates/business-time";
import type { DayResult, WeekResult } from "@/lib/hr/attendance-rules";
import { daysBetween, isWorkDay } from "@/lib/hr/hr-time";
import type { AdvanceRecoveryMode, OneOffItemKind, PayFrequency, PayItemSection, PayRunItemKind, PayRunKind, PayRunWarning, PayType } from "@/lib/hr/hr-values";
import * as gratuityStep from "@/lib/hr/pay-steps/gratuity";
import * as lateStep from "@/lib/hr/pay-steps/late";
import * as pfStep from "@/lib/hr/pay-steps/pf";
import * as taxStep from "@/lib/hr/pay-steps/tax";
import type { PayStepApply } from "@/lib/hr/pay-steps/types";
import * as variableStep from "@/lib/hr/pay-steps/variable";
import {
  countedDays,
  dailyOfMonthly,
  hourlyValue,
  itemDaysIn,
  itemsIn,
  overtimeHourly,
  proratedMonthly,
  rateOn,
  rateSegments,
  type PayItemLike,
  type PayRateLike,
} from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { DEFAULT_HR_SETTINGS, type HrProrateBy, type HrSettings } from "@/lib/settings/sections/hr";

/**
 * One person's pay for one period (docs/HRM_PLAN.md §4.7): the eleven steps,
 * in order, as a pure function. The pay run service (lib/hr/pay-runs.ts)
 * reads the facts (rates, lines, hours, leave, holidays, commission, one-off
 * lines, open advances) and hands them in; the same facts always give the
 * same payslip, so a draft worked out again changes only where a fact did.
 *
 *   1. who is in       `payInclusion`: employed in the period, with a rate in it
 *   2. days            the period's, the employed ones, unpaid leave, absences, paid holidays
 *   3. basic pay       monthly by the day (a rate change splits it), hourly by the
 *                      confirmed and approved minutes, daily by the days worked;
 *                      unpaid leave off a monthly rate as a minus line
 *   4. overtime        when Settings → HR switches it on and the person is eligible
 *   5. holiday work    hours × an hour's pay × (holiday multiplier − 1)
 *   6. commission      and target bonuses (lib/hr/commission.ts, handed in)
 *   7. regular lines   allowances, deductions, contributions held in the period
 *   8. one-off lines   pending ones, and lines typed into the draft
 *   9. advances        taken back, never past what leaves net pay at 0
 *  10. rounding        every line to the currency; totals are sums of lines
 *  11. warnings        as `{ kind, params }` for the screen to word
 *
 * HRM2 (docs/HRM2_PLAN.md §6.2) adds five pay steps, each its own file in
 * ./pay-steps and each off until its switch is on: late and early (before
 * overtime), variable pay (after the one-offs), the provident fund and
 * gratuity (after the regular deductions), and income tax (before advances).
 * Their data comes in `steps`, read by each step's `load`.
 *
 * Client-safe and free of the database: tests/hr-pay-calc.test.ts proves
 * each step, and the pay run page could preview with it.
 */

// ---------------------------------------------------------------------------
// Pay periods (P24)

export interface PayPeriod {
  /** First day, "YYYY-MM-DD". */
  from: string;
  /** Last day. */
  to: string;
}

export interface PayPeriodSettings {
  /** The day of the month a monthly period starts on, 1–28. */
  monthlyPeriodStartDay: number;
  /** The day weekly and fortnightly periods count from; null until Settings → HR sets it. */
  weeklyPeriodStart: string | null;
}

const dayNumber = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / 86_400_000);
};

/** The period of a frequency that `day` falls in; null for a weekly or fortnightly one before Settings → HR names its first day. */
export function payPeriodOf(frequency: PayFrequency, day: string, settings: PayPeriodSettings): PayPeriod | null {
  if (frequency === "monthly") {
    const start = Math.min(Math.max(Math.trunc(settings.monthlyPeriodStartDay) || 1, 1), 28);
    const month = day.slice(0, 7);
    const startOf = (value: string) => `${value}-${String(start).padStart(2, "0")}`;
    const from = Number(day.slice(8, 10)) >= start ? startOf(month) : startOf(addMonths(month, -1));
    return { from, to: addDays(startOf(addMonths(from.slice(0, 7), 1)), -1) };
  }
  if (!settings.weeklyPeriodStart) return null;
  const length = frequency === "weekly" ? 7 : 14;
  const steps = Math.floor((dayNumber(day) - dayNumber(settings.weeklyPeriodStart)) / length);
  const from = addDays(settings.weeklyPeriodStart, steps * length);
  return { from, to: addDays(from, length - 1) };
}

/** The key that keeps one person in one active pay run per period (P24, `pay_run_lines.period_key`). */
export function periodKeyOf(frequency: PayFrequency, period: PayPeriod): string {
  return `${frequency}:${period.from}`;
}

// ---------------------------------------------------------------------------
// Step 1: who is in

export interface PayEmploymentLike {
  status: "active" | "ended";
  hireDate: string;
  endDate: string | null;
  payFrequency: PayFrequency;
}

/** The days of the period someone was employed, or null when none. */
export function employedIn(period: PayPeriod, employment: Pick<PayEmploymentLike, "hireDate" | "endDate">): PayPeriod | null {
  const from = employment.hireDate > period.from ? employment.hireDate : period.from;
  const to = employment.endDate && employment.endDate < period.to ? employment.endDate : period.to;
  return from <= to ? { from, to } : null;
}

/**
 * Whether someone is on a run (§4.7 step 1): paid at the run's frequency,
 * employed on a day of the period (still, or until a day in it), with a rate
 * on one of those days. "no_rate" is a warning; "out" is not mentioned.
 */
export function payInclusion(
  employee: PayEmploymentLike,
  rates: readonly PayRateLike[],
  run: { frequency: PayFrequency; period: PayPeriod },
): "in" | "no_rate" | "out" {
  if (employee.payFrequency !== run.frequency) return "out";
  if (employee.status === "ended" && (!employee.endDate || employee.endDate < run.period.from)) return "out";
  const employed = employedIn(run.period, employee);
  if (!employed) return "out";
  return rateSegments(rates, employed.from, employed.to).length > 0 ? "in" : "no_rate";
}

// ---------------------------------------------------------------------------
// The calculation

export interface PayCalcSettings {
  prorateBy: HrProrateBy;
  /** Take unexplained absences off a monthly rate at once (P26); off, the draft offers it. */
  deductAbsence: boolean;
  /** Overtime is switched on (a daily or a weekly threshold is set, P15). */
  overtimeOn: boolean;
  overtimeMultiplier: number;
  holidayMultiplier: number;
  /** A full-time week's hours (P23). */
  weeklyHours: number;
}

/** One day's paid time: confirmed and approved minutes, of which overtime. */
export interface PayDayTime {
  day: string;
  workedMinutes: number;
  overtimeMinutes: number;
}

/** What the hours say for the period (lib/hr/payable-time.ts `payableMinutesFor`). */
export interface PayTime {
  days: readonly PayDayTime[];
  /** Days with a shift (in a week without a roster, a working day) and nobody clocked in, no leave and no holiday (P14). */
  absentDays: readonly string[];
  /** Entries still open or with no clock out (P12): they pay nothing until fixed. */
  missingOut: number;
  /** Offline entries nobody confirmed yet (P11). */
  unconfirmed: number;
  /** Entries not approved on the timesheet (P16). */
  unapproved: number;
  /** HRM2 (W1-B): the days late or gone early past the grace, forgiven ones (Q13) taken out; read only while the late rule is on. */
  lateness?: readonly PayLateness[];
}

/** One day's lateness as the late rule reads it (./pay-steps/late.ts). */
export interface PayLateness {
  day: string;
  lateMinutes: number;
  earlyMinutes: number;
}

/**
 * The attendance rules' days as the pay run reads them (lib/hr/attendance-rules.ts
 * `summarizeAttendance`, `count: "payable"`). Weekly overtime belongs to a
 * week, not a day, but pay reads it by day (an hourly rate can change in the
 * period), so it sits on the week's last worked days in the period, at most
 * their ordinary minutes each, any rest on the last of them.
 */
export function payDaysOf(days: readonly DayResult[], weeks: readonly WeekResult[]): PayDayTime[] {
  const paid = new Map<string, PayDayTime>();
  for (const day of days) {
    if (day.workedMinutes > 0) paid.set(day.day, { day: day.day, workedMinutes: day.workedMinutes, overtimeMinutes: day.dailyOvertimeMinutes });
  }
  for (const week of weeks) {
    let rest = week.weeklyOvertimeMinutes;
    const own = [...paid.values()].filter((day) => day.day >= week.weekStart && day.day <= week.weekEnd).sort((a, b) => b.day.localeCompare(a.day));
    for (const day of own) {
      const take = Math.min(rest, Math.max(0, day.workedMinutes - day.overtimeMinutes));
      day.overtimeMinutes += take;
      rest -= take;
    }
    if (rest > 0 && own[0]) own[0].overtimeMinutes += rest;
  }
  return [...paid.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** A day of approved leave in the period: a whole or half working day, paid or not. */
export interface PayLeaveDay {
  day: string;
  days: number;
  paid: boolean;
}

/** A holiday that counts for the person: their home branch's or every branch's. */
export interface PayHoliday {
  day: string;
  paid: boolean;
}

/** A recurring pay line (`employee_pay_items`). */
export interface PayCalcItem extends PayItemLike {
  name: string;
  accountId?: string | null;
}

/** A pending one-off line (`employee_one_off_items`). */
export interface PayCalcOneOff {
  id: string;
  section: PayItemSection;
  name: string;
  amount: number;
  accountId?: string | null;
  /** HRM2: what made it; a provident fund or gratuity payout is a line of its own kind. */
  kind?: OneOffItemKind;
}

/** HRM2: the payslip kind of an earning one-off a feature made; one typed by hand stays "other". */
const ONE_OFF_LINE_KINDS: Partial<Record<OneOffItemKind, PayRunItemKind>> = { pf_payout: "pf_payout", gratuity: "gratuity", arrears: "arrears", reimbursement: "reimbursement" };

/** A line someone typed into the draft; it stays through a recalculation. */
export interface PayCalcManual {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  amount: number;
  quantity?: number | null;
  rate?: number | null;
  accountId?: string | null;
}

/** An open advance, oldest first (P27). */
export interface PayCalcAdvance {
  id: string;
  number: string;
  /** What is still owed. */
  balance: number;
  recovery: AdvanceRecoveryMode;
  perRunAmount: number | null;
}

export interface PayCalcInput {
  period: PayPeriod;
  currency: string;
  settings: PayCalcSettings;
  employee: {
    id: string;
    hireDate: string;
    endDate: string | null;
    workDays: readonly number[];
    overtimeEligible: boolean;
  };
  rates: readonly PayRateLike[];
  items: readonly PayCalcItem[];
  time: PayTime;
  leave: readonly PayLeaveDay[];
  holidays: readonly PayHoliday[];
  /** The commission and target bonus earned in the period; none for someone without a login. */
  commission?: { commission: number; bonus: number } | null;
  oneOffs?: readonly PayCalcOneOff[];
  manual?: readonly PayCalcManual[];
  advances?: readonly PayCalcAdvance[];
  /** Where an earning or a contribution with no account of its own is booked (Settings → HR). */
  defaultExpenseAccountId?: string | null;
  /** HRM2: a monthly run or a bonus run; regular when not said. */
  runKind?: PayRunKind;
  /** HRM2: Settings → HR as the pay steps read it; the defaults (every switch off) when not given. */
  hr?: HrSettings;
  /** HRM2: each pay step's share for this person, as its `load` read it (./pay-steps/types.ts). */
  steps?: PayStepsData;
}

/** What each HRM2 pay step's `load` read for one person. */
export interface PayStepsData {
  late?: lateStep.LateStepData;
  variable?: variableStep.VariableStepData;
  pf?: pfStep.PfStepData;
  gratuity?: gratuityStep.GratuityStepData;
  tax?: taxStep.TaxStepData;
}

/** One payslip line, as `pay_run_items` keeps it. */
export interface PayItemDraft {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  quantity: number | null;
  rate: number | null;
  amount: number;
  accountId: string | null;
  advanceId: string | null;
  oneOffId: string | null;
  source: "auto" | "manual";
}

export interface PayCalcResult {
  /** The rate that holds on the last day employed in the period. */
  payType: PayType;
  baseAmount: number;
  daysInPeriod: number;
  daysPaid: number;
  workedMinutes: number;
  overtimeMinutes: number;
  holidayMinutes: number;
  unpaidLeaveDays: number;
  absentDays: number;
  items: PayItemDraft[];
  gross: number;
  /** Everything kept back, the advances taken back included. */
  deductions: number;
  net: number;
  employerCost: number;
  warnings: PayRunWarning[];
}

/** What may be typed into a draft: an earning, a deduction or a contribution, of the kinds a person adds. */
export const MANUAL_ITEM_KINDS: Record<PayItemSection, readonly PayRunItemKind[]> = {
  earning: ["bonus", "allowance", "absence", "other"],
  deduction: ["other"],
  employer: ["contribution"],
};

/** A regular line worked out as a percent of basic or gross pay: its `rate` is that percent, not money. */
export function isPercentLine(item: { kind: string; rate?: number | null; quantity?: number | null }): boolean {
  return (item.kind === "allowance" || item.kind === "other" || item.kind === "contribution") && item.rate !== null && item.rate !== undefined && (item.quantity ?? null) === null;
}

/** The auto lines' names; the screens and the payslip word them by kind in the reader's language. */
export const PAY_ITEM_NAMES = {
  basic: "Basic pay",
  hours: "Hours worked",
  days: "Days worked",
  unpaid_leave: "Unpaid leave",
  absence: "Absence",
  paid_leave: "Paid leave",
  holiday: "Holiday pay",
  holiday_work: "Holiday work",
  overtime: "Overtime",
  commission: "Commission",
  bonus: "Target bonus",
  advance_recovery: "Advance",
} as const;

const hoursOf = (minutes: number) => Math.round((minutes / 60) * 10_000) / 10_000;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Works out one person's pay for the period (§4.7). Call `payInclusion`
 * first: this assumes they are on the run.
 */
export function calculatePay(input: PayCalcInput): PayCalcResult {
  const { period, currency, settings, employee } = input;
  const q = (value: number) => quantizeToCurrency(value, currency);
  const items: PayItemDraft[] = [];
  const warnings: PayRunWarning[] = [];
  const add = (item: Omit<PayItemDraft, "amount" | "accountId" | "advanceId" | "oneOffId" | "source" | "quantity" | "rate"> & Partial<PayItemDraft> & { amount: number }) => {
    const amount = q(item.amount);
    if (amount === 0 && item.source !== "manual") return;
    items.push({
      quantity: null,
      rate: null,
      accountId: null,
      advanceId: null,
      oneOffId: null,
      source: "auto",
      ...item,
      amount,
    });
  };
  // HRM2: a pay step's lines go through `add` like every other line, so they are rounded and a zero is dropped.
  const runStep = <T>(apply: PayStepApply<T>, data: T | undefined) => {
    const result = apply(
      { period, currency, runKind: input.runKind ?? "regular", hr: input.hr ?? DEFAULT_HR_SETTINGS, settings, employee, time: input.time, data },
      items,
    );
    for (const line of result.items) {
      add({ section: line.section, kind: line.kind, name: line.name, quantity: line.quantity ?? null, rate: line.rate ?? null, amount: line.amount, accountId: line.accountId ?? null, oneOffId: line.oneOffId ?? null });
    }
    warnings.push(...result.warnings);
  };
  const workDays = employee.workDays;
  const workDaysPerWeek = workDays.length;
  const weeklyHours = settings.weeklyHours;
  const dayHours = workDaysPerWeek > 0 ? weeklyHours / workDaysPerWeek : 0;

  // Step 2: the days.
  const employed = employedIn(period, employee) ?? { from: period.from, to: period.from };
  const inEmployment = (day: string) => day >= employed.from && day <= employed.to;
  const daysInPeriod = countedDays(period.from, period.to, settings.prorateBy, workDays);
  const holidays = new Map(input.holidays.map((holiday) => [holiday.day, holiday]));
  const leave = input.leave.filter((entry) => inEmployment(entry.day));
  const unpaidLeave = leave.filter((entry) => !entry.paid);
  const paidLeave = leave.filter((entry) => entry.paid);
  const absent = input.time.absentDays.filter(inEmployment);
  const time = input.time.days.filter((entry) => inEmployment(entry.day));
  const rateFor = (day: string) => rateOn(input.rates, day);
  const last = rateFor(employed.to) ?? rateSegments(input.rates, employed.from, employed.to).at(-1)?.rate ?? null;
  const paidOvertime = settings.overtimeOn && employee.overtimeEligible;

  // Step 3: basic pay. Monthly by the day.
  const monthly = proratedMonthly(input.rates, period, { from: employee.hireDate, to: employee.endDate }, { prorateBy: settings.prorateBy, workDays });
  for (const part of monthly.parts) {
    const whole = monthly.parts.length === 1 && part.days === monthly.periodDays;
    add({ section: "earning", kind: "basic", name: PAY_ITEM_NAMES.basic, quantity: whole ? null : part.days, rate: part.rate, amount: part.amount });
  }
  // A day counts towards a monthly rate's share when the share counts it.
  const countsForMonthly = (day: string) => settings.prorateBy === "calendar_days" || isWorkDay(day, workDays);
  const offMonthly = (days: ReadonlyArray<{ day: string; days: number }>): { count: number; amount: number; rate: number | null } => {
    let total = 0;
    let count = 0;
    const dailyRates = new Set<number>();
    for (const entry of days) {
      const rate = rateFor(entry.day);
      if (!rate || rate.payType !== "monthly" || !countsForMonthly(entry.day)) continue;
      const daily = dailyOfMonthly(rate.amount, monthly.periodDays);
      dailyRates.add(q(daily));
      total += daily * entry.days;
      count += entry.days;
    }
    if (count === 0) return { count: 0, amount: 0, rate: null };
    const rate = dailyRates.size === 1 ? [...dailyRates][0]! : null;
    return { count, amount: total, rate };
  };
  const unpaid = offMonthly(unpaidLeave);
  if (unpaid.count > 0) add({ section: "earning", kind: "unpaid_leave", name: PAY_ITEM_NAMES.unpaid_leave, quantity: unpaid.count, rate: unpaid.rate, amount: -unpaid.amount });
  const absence = offMonthly(absent.map((day) => ({ day, days: 1 })));
  if (absent.length > 0) {
    if (settings.deductAbsence && absence.count > 0) {
      add({ section: "earning", kind: "absence", name: PAY_ITEM_NAMES.absence, quantity: absence.count, rate: absence.rate, amount: -absence.amount });
    } else if (!(input.manual ?? []).some((line) => line.kind === "absence")) {
      // P26: off by default, the draft says so and offers the line (its amount is what one press adds).
      warnings.push({ kind: "absent", employeeId: employee.id, params: { days: absent.length, amount: absence.count > 0 ? q(absence.amount) : 0 } });
    }
  }

  // Hourly by the minutes (overtime apart when it is paid as overtime), daily by the days worked.
  const hourly = new Map<number, number>();
  const daily = new Map<number, number>();
  for (const entry of time) {
    const rate = rateFor(entry.day);
    if (!rate) continue;
    const ordinary = Math.max(0, entry.workedMinutes - (paidOvertime ? entry.overtimeMinutes : 0));
    if (rate.payType === "hourly" && ordinary > 0) hourly.set(rate.amount, (hourly.get(rate.amount) ?? 0) + ordinary);
    if (rate.payType === "daily" && entry.workedMinutes > 0) daily.set(rate.amount, (daily.get(rate.amount) ?? 0) + 1);
  }
  for (const [rate, minutes] of hourly) add({ section: "earning", kind: "basic", name: PAY_ITEM_NAMES.hours, quantity: hoursOf(minutes), rate, amount: (minutes / 60) * rate });
  for (const [rate, days] of daily) add({ section: "earning", kind: "basic", name: PAY_ITEM_NAMES.days, quantity: days, rate, amount: days * rate });

  // Paid leave and paid holidays not worked, on an hourly or a daily rate (a monthly rate already pays them).
  const dayValue = (day: string): { rate: number; value: number } | null => {
    const rate = rateFor(day);
    if (!rate || rate.payType === "monthly") return null;
    return rate.payType === "hourly" ? { rate: rate.amount, value: dayHours * rate.amount } : { rate: rate.amount, value: rate.amount };
  };
  const byValue = (entries: ReadonlyArray<{ day: string; days: number }>) => {
    const groups = new Map<number, { days: number; amount: number }>();
    for (const entry of entries) {
      const value = dayValue(entry.day);
      if (!value) continue;
      const group = groups.get(value.value) ?? { days: 0, amount: 0 };
      group.days += entry.days;
      group.amount += entry.days * value.value;
      groups.set(value.value, group);
    }
    return groups;
  };
  for (const [rate, group] of byValue(paidLeave)) add({ section: "earning", kind: "paid_leave", name: PAY_ITEM_NAMES.paid_leave, quantity: group.days, rate, amount: group.amount });
  const workedDays = new Set(time.filter((entry) => entry.workedMinutes > 0).map((entry) => entry.day));
  const paidHolidays = daysBetween(employed.from, employed.to)
    .filter((day) => holidays.get(day)?.paid && isWorkDay(day, workDays) && !workedDays.has(day))
    .map((day) => ({ day, days: 1 }));
  for (const [rate, group] of byValue(paidHolidays)) add({ section: "earning", kind: "holiday", name: PAY_ITEM_NAMES.holiday, quantity: group.days, rate, amount: group.amount });

  // HRM2 step: late and early deductions (W1-B), after the absences, before overtime.
  runStep(lateStep.apply, input.steps?.late);

  // Step 4: overtime, at the person's own figure or an hour × the multiplier.
  const overtimeOptions = { multiplier: settings.overtimeMultiplier, weeklyHours, workDaysPerWeek };
  if (paidOvertime) {
    const groups = new Map<number, number>();
    for (const entry of time) {
      const rate = rateFor(entry.day);
      if (!rate || entry.overtimeMinutes <= 0) continue;
      const hourRate = q(overtimeHourly(rate, overtimeOptions));
      groups.set(hourRate, (groups.get(hourRate) ?? 0) + entry.overtimeMinutes);
    }
    for (const [rate, minutes] of groups) add({ section: "earning", kind: "overtime", name: PAY_ITEM_NAMES.overtime, quantity: hoursOf(minutes), rate, amount: (minutes / 60) * rate });
  }

  // Step 5: holiday work, the multiplier less the one already in basic pay.
  const holidayMinutes = sum(time.filter((entry) => holidays.has(entry.day)).map((entry) => entry.workedMinutes));
  if (paidOvertime && settings.holidayMultiplier > 1) {
    const groups = new Map<number, number>();
    for (const entry of time) {
      const rate = rateFor(entry.day);
      if (!rate || !holidays.has(entry.day)) continue;
      const ordinary = Math.max(0, entry.workedMinutes - entry.overtimeMinutes);
      if (ordinary <= 0) continue;
      const extra = q(hourlyValue(rate, { weeklyHours, workDaysPerWeek }) * (settings.holidayMultiplier - 1));
      groups.set(extra, (groups.get(extra) ?? 0) + ordinary);
    }
    for (const [rate, minutes] of groups) add({ section: "earning", kind: "holiday", name: PAY_ITEM_NAMES.holiday_work, quantity: hoursOf(minutes), rate, amount: (minutes / 60) * rate });
  }

  // Step 6: commission and target bonus.
  if (input.commission) {
    add({ section: "earning", kind: "commission", name: PAY_ITEM_NAMES.commission, amount: input.commission.commission });
    add({ section: "earning", kind: "bonus", name: PAY_ITEM_NAMES.bonus, amount: input.commission.bonus });
  }

  // Basic pay as a percent line reads it: unpaid leave, absences and (HRM2) late and early days taken off.
  const basicKinds: ReadonlySet<PayRunItemKind> = new Set(["basic", "unpaid_leave", "absence", "late", "early"]);
  const basic = () => sum(items.filter((item) => basicKinds.has(item.kind)).map((item) => item.amount));
  const earnings = () => sum(items.filter((item) => item.section === "earning").map((item) => item.amount));
  // HRM2 (W2-B): an expense paid back is not pay: a percent of gross never counts it.
  const payEarnings = () => sum(items.filter((item) => item.section === "earning" && item.kind !== "reimbursement").map((item) => item.amount));

  // Step 7: the regular lines held in the period, fixed (prorated over the days they held, when they prorate) or a percent.
  const regular = itemsIn(input.items, employed.from, employed.to);
  const kindOf = (section: PayItemSection): PayRunItemKind => (section === "earning" ? "allowance" : section === "deduction" ? "other" : "contribution");
  const fixedAmount = (item: PayCalcItem) => {
    if (!item.prorate) return item.value;
    const held = itemDaysIn(item, employed.from, employed.to);
    if (!held || daysInPeriod <= 0) return 0;
    const days = countedDays(held.from, held.to, settings.prorateBy, workDays);
    return days >= daysInPeriod ? item.value : (item.value * days) / daysInPeriod;
  };
  const regularLine = (item: PayCalcItem, amount: number) =>
    add({ section: item.section, kind: kindOf(item.section), name: item.name, rate: item.calc === "fixed" ? null : item.value, amount, accountId: item.accountId ?? null });
  for (const item of regular.filter((entry) => entry.section === "earning" && entry.calc !== "percent_of_gross")) {
    regularLine(item, item.calc === "fixed" ? fixedAmount(item) : (basic() * item.value) / 100);
  }

  // Step 8: the one-off lines and the draft's own lines; their earnings are part of gross.
  for (const oneOff of input.oneOffs ?? []) {
    const featureKind = oneOff.section === "earning" && oneOff.kind ? ONE_OFF_LINE_KINDS[oneOff.kind] : undefined;
    add({ section: oneOff.section, kind: featureKind ?? (oneOff.section === "employer" ? "contribution" : "other"), name: oneOff.name, amount: oneOff.amount, accountId: oneOff.accountId ?? null, oneOffId: oneOff.id });
  }
  for (const line of input.manual ?? []) {
    add({ section: line.section, kind: line.kind, name: line.name, quantity: line.quantity ?? null, rate: line.rate ?? null, amount: line.amount, accountId: line.accountId ?? null, source: "manual" });
  }

  // HRM2 step: variable pay (W1-B), part of gross like the one-offs.
  runStep(variableStep.apply, input.steps?.variable);

  // Percent of gross on the earnings above (never on itself).
  const grossBefore = payEarnings();
  for (const item of regular.filter((entry) => entry.section === "earning" && entry.calc === "percent_of_gross")) regularLine(item, (grossBefore * item.value) / 100);
  const gross = earnings();
  const grossPay = payEarnings();
  const basicPay = basic();
  for (const item of regular.filter((entry) => entry.section !== "earning")) {
    regularLine(item, item.calc === "fixed" ? fixedAmount(item) : ((item.calc === "percent_of_basic" ? basicPay : grossPay) * item.value) / 100);
  }

  // HRM2 steps, after every earning: the provident fund and gratuity (W1-E), then income tax (W1-D).
  runStep(pfStep.apply, input.steps?.pf);
  runStep(gratuityStep.apply, input.steps?.gratuity);
  runStep(taxStep.apply, input.steps?.tax);

  // Step 9: advances, oldest first, never past net pay of 0.
  const kept = sum(items.filter((item) => item.section === "deduction").map((item) => item.amount));
  const before = q(gross - kept);
  if (before < 0) warnings.push({ kind: "net_negative", employeeId: employee.id, params: { amount: before } });
  let available = Math.max(0, before);
  for (const advance of input.advances ?? []) {
    const wanted = q(advance.recovery === "next_run" ? advance.balance : advance.recovery === "per_run" ? Math.min(advance.perRunAmount ?? 0, advance.balance) : 0);
    if (wanted <= 0) continue;
    const taken = q(Math.min(wanted, available));
    if (taken > 0) {
      add({ section: "deduction", kind: "advance_recovery", name: `${PAY_ITEM_NAMES.advance_recovery} ${advance.number}`, amount: taken, advanceId: advance.id });
      available = q(available - taken);
    }
    if (taken < wanted) warnings.push({ kind: "advance_short", employeeId: employee.id, params: { number: advance.number, left: q(wanted - taken) } });
  }

  // An earning or a contribution with no account of its own goes to the salary expense account.
  for (const item of items) {
    if (item.section !== "deduction" && !item.accountId) item.accountId = input.defaultExpenseAccountId ?? null;
  }

  // Step 10: totals are sums of the rounded lines.
  const total = (section: PayItemSection) => q(sum(items.filter((item) => item.section === section).map((item) => item.amount)));
  const grossTotal = total("earning");
  const deductions = total("deduction");
  const employerCost = total("employer");

  // Step 11: what to look at before approving.
  if (input.time.missingOut > 0) warnings.push({ kind: "missing_out", employeeId: employee.id, params: { count: input.time.missingOut } });
  if (input.time.unconfirmed > 0) warnings.push({ kind: "unconfirmed", employeeId: employee.id, params: { count: input.time.unconfirmed } });
  if (input.time.unapproved > 0) warnings.push({ kind: "unapproved", employeeId: employee.id, params: { count: input.time.unapproved } });

  const unpaidDays = sum(unpaidLeave.map((entry) => entry.days));
  const employedDays = countedDays(employed.from, employed.to, settings.prorateBy, workDays);
  const deductedAbsences = settings.deductAbsence ? absence.count : 0;
  return {
    payType: last?.payType ?? "monthly",
    baseAmount: last?.amount ?? 0,
    daysInPeriod,
    daysPaid: Math.max(0, employedDays - unpaid.count - deductedAbsences),
    workedMinutes: sum(time.map((entry) => entry.workedMinutes)),
    overtimeMinutes: paidOvertime ? sum(time.map((entry) => entry.overtimeMinutes)) : 0,
    holidayMinutes,
    unpaidLeaveDays: unpaidDays,
    absentDays: absent.length,
    items,
    gross: grossTotal,
    deductions,
    net: q(grossTotal - deductions),
    employerCost,
    warnings,
  };
}

/** The totals of a line from its items (after a line is added to or taken off a draft). */
export function payTotals(items: ReadonlyArray<Pick<PayItemDraft, "section" | "amount">>, currency: string) {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const total = (section: PayItemSection) => q(sum(items.filter((item) => item.section === section).map((item) => item.amount)));
  const gross = total("earning");
  const deductions = total("deduction");
  return { gross, deductions, net: q(gross - deductions), employerCost: total("employer") };
}
