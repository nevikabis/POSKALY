import { addDays } from "@/lib/dates/business-time";
import { daysBetween, isWorkDay } from "@/lib/hr/hr-time";
import type { PayChangeBasis, PayChangeStatus, PayType } from "@/lib/hr/hr-values";
import { rateSegments, type PayRateLike } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { HrProrateBy } from "@/lib/settings/sections/hr";

/**
 * The rules of a pay change (docs/HRM2_PLAN.md §4.11, Q21), as pure
 * functions: a raise worked out from a percent or an amount, what stops a
 * proposal, where a batch stands, the day the new rate is written from, and
 * the back pay (arrears) of the pay runs already approved.
 *
 * A change approved writes its rate through lib/hr/pay-rates.ts. Nothing an
 * approved pay run paid is ever changed (P16): when the change reaches back
 * into a run already approved, the rate is written from the day after the
 * last paid day, and the difference of every approved run since the change's
 * own day becomes one `arrears` one-off for the next run.
 *
 * The arrears of a run are the basic pay it paid at the old rate, priced
 * again at the new one, on the days from the change's day:
 *   monthly  (new − old) × the days it paid ÷ the days its shares were of
 *            (`pay_run_lines.days_in_period`), unpaid leave and absences it
 *            took off left out; a whole period is the difference itself
 *   daily    (new − old) × the days worked, paid leave and paid holidays
 *   hourly   (new − old) × the ordinary hours worked, and a working day's
 *            hours for each day of paid leave and paid holiday
 * Overtime and holiday work keep the rate they were paid at.
 *
 * Client-safe: the Pay changes tab, the employee's card and the tests read
 * the same answers.
 */

export const PAY_CHANGE_LIMITS = { reason: 500, batchName: 120, batchPeople: 1000, percent: 1000, amount: 1_000_000_000 } as const;

/** A raise of `value` (a percent, or an amount added) on `from`, rounded to the currency; never below zero. */
export function raisedAmount(from: number, basis: PayChangeBasis, value: number, currency: string): number {
  const raised = basis === "percent" ? from * (1 + value / 100) : from + value;
  return Math.max(0, quantizeToCurrency(raised, currency));
}

/** The change as a percent of the old rate, to two places; null from nothing. */
export function changePercent(from: number, to: number): number | null {
  if (!(from > 0)) return null;
  return Math.round(((to - from) / from) * 10_000) / 100;
}

/** Why a change cannot be proposed (or applied): the rule it breaks. */
export type PayChangeProblem = "no_rate" | "same_amount" | "before_hire" | "after_end" | "later_rate";

/**
 * What stops a change of someone's rate from `effectiveFrom`: no rate holds
 * that day (set the first one on the Pay tab), the new rate is the old one,
 * the day is before they joined or after they left, or a rate already set
 * starts after the day the new one would be written from (it would undo the
 * change; change that one instead).
 */
export function payChangeProblem(input: {
  current: Pick<PayRateLike, "amount"> | null;
  toAmount: number;
  effectiveFrom: string;
  hireDate: string;
  endDate: string | null;
  /** The first day of a rate set after the day the new rate is written from, if any. */
  laterRateFrom: string | null;
}): PayChangeProblem | null {
  if (input.effectiveFrom < input.hireDate) return "before_hire";
  if (input.endDate && input.effectiveFrom > input.endDate) return "after_end";
  if (!input.current) return "no_rate";
  if (input.current.amount === input.toAmount) return "same_amount";
  if (input.laterRateFrom) return "later_rate";
  return null;
}

/** The day an approved change's rate is written from: its own day, or the day after the last day a pay run paid. */
export function rateWriteDay(effectiveFrom: string, lockedThrough: string | null): string {
  return lockedThrough && effectiveFrom <= lockedThrough ? addDays(lockedThrough, 1) : effectiveFrom;
}

/** A rate set after the day the new one is written from: the first one, or null. */
export function laterRateFrom(rates: ReadonlyArray<Pick<PayRateLike, "effectiveFrom">>, writeDay: string): string | null {
  const later = rates.map((rate) => rate.effectiveFrom).filter((day) => day > writeDay).sort();
  return later[0] ?? null;
}

/**
 * Where a batch stands from its changes: a draft while any is still a draft,
 * waiting while any waits, applied once any was applied, refused when all
 * were, otherwise withdrawn.
 */
export function batchStatusOf(statuses: readonly PayChangeStatus[]): PayChangeStatus {
  if (statuses.includes("draft")) return "draft";
  if (statuses.includes("pending")) return "pending";
  if (statuses.some((status) => status === "applied" || status === "approved")) return "applied";
  if (statuses.length > 0 && statuses.every((status) => status === "rejected")) return "rejected";
  return "cancelled";
}

// ---------------------------------------------------------------------------
// Arrears

/** An approved pay run the change reaches back into, as its line paid this person. */
export interface ArrearsRun {
  runId: string;
  number: string;
  periodStart: string;
  periodEnd: string;
  /** The days a monthly rate's shares were of on this run (`pay_run_lines.days_in_period`). */
  daysInPeriod: number;
  /** The run took unexplained absences off a monthly rate (it has an absence line). */
  absenceDeducted: boolean;
}

/** What the days of the runs paid: worked time, leave and holidays, by day. */
export interface ArrearsDays {
  /** Ordinary minutes paid at the rate (overtime apart, when overtime is paid as overtime). */
  workedMinutes: ReadonlyMap<string, number>;
  /** Unpaid leave: a whole day 1, half a day 0.5. */
  unpaidLeave: ReadonlyMap<string, number>;
  /** Paid leave: a whole day 1, half a day 0.5. */
  paidLeave: ReadonlyMap<string, number>;
  /** Days with a shift and nobody clocked in (P14). */
  absent: ReadonlySet<string>;
  /** Paid holidays on a working day. */
  paidHolidays: ReadonlySet<string>;
}

export interface ArrearsInput {
  effectiveFrom: string;
  payType: PayType;
  toAmount: number;
  /** Every rate the runs paid by, before the change. */
  rates: readonly PayRateLike[];
  employment: { hireDate: string; endDate: string | null };
  runs: readonly ArrearsRun[];
  days: ArrearsDays;
  prorateBy: HrProrateBy;
  workDays: readonly number[];
  /** A full-time week's hours: a working day is the week's hours over its working days. */
  weeklyHours: number;
  currency: string;
}

export interface ArrearsLine {
  runId: string;
  number: string;
  /** The days of the run the change reaches. */
  from: string;
  to: string;
  /** Days (monthly, daily) or hours (hourly) paid at the old rate. */
  units: number;
  unit: "days" | "hours";
  /** Rounded to the currency on its own. */
  amount: number;
}

export interface Arrears {
  lines: ArrearsLine[];
  /** The lines added up: the one-off for the next pay run. */
  total: number;
}

const minDay = (a: string, b: string) => (a < b ? a : b);
const maxDay = (a: string, b: string) => (a > b ? a : b);
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * The back pay of the approved runs from the change's day (Q21): one line a
 * run, the days or hours it paid at an older rate of the same kind, priced
 * at the difference. A run that paid nothing at an older rate has no line.
 */
export function arrearsFor(input: ArrearsInput): Arrears {
  const q = (value: number) => quantizeToCurrency(value, input.currency);
  const { days, workDays } = input;
  const workDaysPerWeek = workDays.length;
  const dayHours = workDaysPerWeek > 0 ? input.weeklyHours / workDaysPerWeek : 0;
  const countsForMonthly = (day: string) => input.prorateBy === "calendar_days" || isWorkDay(day, workDays);
  const lines: ArrearsLine[] = [];

  for (const run of [...input.runs].sort((a, b) => a.periodStart.localeCompare(b.periodStart))) {
    const from = maxDay(maxDay(input.effectiveFrom, run.periodStart), input.employment.hireDate);
    const to = input.employment.endDate ? minDay(run.periodEnd, input.employment.endDate) : run.periodEnd;
    if (from > to) continue;
    let units = 0;
    let amount = 0;
    for (const segment of rateSegments(input.rates, from, to)) {
      if (segment.rate.payType !== input.payType) continue;
      const difference = input.toAmount - segment.rate.amount;
      if (difference === 0) continue;
      const span = daysBetween(segment.from, segment.to);
      if (input.payType === "monthly") {
        let paid = 0;
        for (const day of span) {
          if (!countsForMonthly(day)) continue;
          const off = (days.unpaidLeave.get(day) ?? 0) + (run.absenceDeducted && days.absent.has(day) ? 1 : 0);
          paid += Math.max(0, 1 - off);
        }
        if (paid <= 0 || run.daysInPeriod <= 0) continue;
        units += paid;
        // A whole period at one rate is the difference itself, never a sum of daily shares.
        amount += paid >= run.daysInPeriod ? difference : (difference * paid) / run.daysInPeriod;
      } else if (input.payType === "daily") {
        let paid = 0;
        for (const day of span) {
          if ((days.workedMinutes.get(day) ?? 0) > 0) paid += 1;
          else paid += (days.paidLeave.get(day) ?? 0) + (days.paidHolidays.has(day) ? 1 : 0);
        }
        units += paid;
        amount += difference * paid;
      } else {
        let hours = 0;
        for (const day of span) {
          const minutes = days.workedMinutes.get(day) ?? 0;
          if (minutes > 0) hours += minutes / 60;
          else hours += ((days.paidLeave.get(day) ?? 0) + (days.paidHolidays.has(day) ? 1 : 0)) * dayHours;
        }
        units += hours;
        amount += difference * hours;
      }
    }
    const rounded = q(amount);
    if (rounded === 0) continue;
    lines.push({ runId: run.runId, number: run.number, from, to, units: round4(units), unit: input.payType === "hourly" ? "hours" : "days", amount: rounded });
  }
  return { lines, total: q(lines.reduce((sum, line) => sum + line.amount, 0)) };
}

/** The arrears one-off's note: each run and its days, so the payslip line says what it pays back. */
export function arrearsNote(effectiveFrom: string, lines: readonly ArrearsLine[]): string {
  const runs = lines.map((line) => `${line.number} ${line.from === line.to ? line.from : `${line.from}–${line.to}`}`).join("; ");
  return `Pay change from ${effectiveFrom}: ${runs}`.slice(0, 500);
}
