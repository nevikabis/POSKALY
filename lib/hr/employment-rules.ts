import { addDays } from "@/lib/dates/business-time";
import { dailyOfMonthly, type PayRateLike } from "@/lib/hr/pay-rules";
import { roundHalf } from "@/lib/hr/leave-rules";

/**
 * The pure rules of ending someone's employment and hiring them again
 * (docs/HRM_PLAN.md P33), shared by the service and the dialog.
 *
 * - The end date is their last working day. Their login stops at the end of
 *   it: the start of the next day, on the login's sign-in clock.
 * - Until that day has passed they are still employed ("leaving on …"); from
 *   the day after, the file reads "Left".
 * - Leave paid out (encashed) is worth a day's pay per day: a monthly rate ÷
 *   the days of the pay period the end falls in (as an unpaid day is taken
 *   off, P26), a daily rate as it is, an hourly rate × the hours of a working
 *   day. The manager may change the amount.
 */

export const END_REASON_MAX = 200;
export const END_NOTE_MAX = 1000;

/** The access end that matches an end date: the start of the day after, on the login's clock. */
export function accessEndFor(endDate: string): { date: string; time: string } {
  return { date: addDays(endDate, 1), time: "00:00" };
}

/** Whether someone whose employment ends on `endDate` has left by `today`. */
export function hasLeftBy(endDate: string | null, today: string): boolean {
  return endDate !== null && endDate < today;
}

/** The status an end date gives on `today`. */
export function statusForEnd(endDate: string, today: string): "active" | "ended" {
  return hasLeftBy(endDate, today) ? "ended" : "active";
}

/** Why an end date cannot be used, or null. */
export function endDateProblem(input: { endDate: string; hireDate: string; currentEndDate: string | null; status: "active" | "ended" }): "before_hire" | "already_left" | null {
  if (input.endDate < input.hireDate) return "before_hire";
  if (input.status === "ended") return "already_left";
  return null;
}

/** Why a rehire date cannot be used, or null: it must come after the day they left. */
export function rehireDateProblem(input: { hireDate: string; endDate: string | null }): "not_after_end" | null {
  if (input.endDate && input.hireDate <= input.endDate) return "not_after_end";
  return null;
}

/** A day of leave in money, under the rate of their last day. */
export function leaveDayValue(
  rate: Pick<PayRateLike, "payType" | "amount"> | null,
  options: { periodDays: number; weeklyHours: number; workDaysPerWeek: number },
): number {
  if (!rate) return 0;
  if (rate.payType === "monthly") return dailyOfMonthly(rate.amount, options.periodDays);
  if (rate.payType === "daily") return rate.amount;
  const dayHours = options.workDaysPerWeek > 0 ? options.weeklyHours / options.workDaysPerWeek : 0;
  return rate.amount * dayHours;
}

/** One leave type's balance offered for payout. */
export interface EncashOption {
  leaveTypeId: string;
  /** What is left in the year of the end date, once the later leave they had is given back. */
  balance: number;
}

/** One payout asked for. */
export interface EncashChoice {
  leaveTypeId: string;
  days: number;
  amount: number;
}

export type EncashProblem = "unknown_type" | "half_days" | "over_balance" | "not_positive" | "twice";

/** What is wrong with the payouts asked for, by leave type, or an empty list. */
export function encashProblems(choices: readonly EncashChoice[], options: readonly EncashOption[]): Array<{ leaveTypeId: string; problem: EncashProblem }> {
  const problems: Array<{ leaveTypeId: string; problem: EncashProblem }> = [];
  const seen = new Set<string>();
  for (const choice of choices) {
    const option = options.find((entry) => entry.leaveTypeId === choice.leaveTypeId);
    if (seen.has(choice.leaveTypeId)) problems.push({ leaveTypeId: choice.leaveTypeId, problem: "twice" });
    else if (!option) problems.push({ leaveTypeId: choice.leaveTypeId, problem: "unknown_type" });
    else if (!(choice.days > 0) || !(choice.amount > 0)) problems.push({ leaveTypeId: choice.leaveTypeId, problem: "not_positive" });
    else if (roundHalf(choice.days) !== choice.days) problems.push({ leaveTypeId: choice.leaveTypeId, problem: "half_days" });
    else if (choice.days > option.balance + 1e-9) problems.push({ leaveTypeId: choice.leaveTypeId, problem: "over_balance" });
    seen.add(choice.leaveTypeId);
  }
  return problems;
}

/** A leave request against the end date: after it (cancelled), across it (left to the manager), or before it (kept). */
export function leaveAgainstEnd(request: { fromDay: string; toDay: string }, endDate: string): "after" | "across" | "before" {
  if (request.fromDay > endDate) return "after";
  if (request.toDay > endDate) return "across";
  return "before";
}
