import { addDays } from "@/lib/dates/business-time";
import { daysBetween, isWorkDay } from "@/lib/hr/hr-time";
import type { LeaveAccrual } from "@/lib/hr/hr-values";
import type { HrLeaveYear } from "@/lib/settings/sections/hr";

/**
 * The rules of leave (docs/HRM_PLAN.md §4.6, P20–P22), pure: which leave year
 * a day is in, how many days a request takes, what a year grants and accrues,
 * and what carries over at a year's end. The ledger (lib/hr/leave-ledger.ts)
 * posts what these say; the screens show the same numbers.
 *
 * Leave is counted in days, in half-day steps. A request takes only the
 * employee's working days, holidays left out (their home branch's and every
 * branch's). A leave type with no yearly days has no allowance to keep
 * (unpaid leave, compassionate leave): nothing is granted, nothing is checked,
 * and what was taken still shows.
 *
 * Grants: an upfront type gives its days on the year's first day, pro rata by
 * the days employed in that year when someone joins (or leaves) part way
 * (14 a year, joining 1 July: 7). A monthly type gives a twelfth at the start
 * of each month employed; the running total is rounded down to a half day, so
 * every line is a half-day step and twelve months make the whole year. At a
 * year's end what is left carries over up to the type's limit and the rest
 * expires; a negative balance is carried whole, as days still owed.
 */

/** A day the clock never reaches, as a bound for "no end". */
const FAR_FUTURE = "9999-12-31";

/** Rounds to the nearest half day. */
export function roundHalf(days: number): number {
  return Math.round(days * 2) / 2;
}

/** Rounds down to a half day (with a hair of slack for float error). */
export function floorHalf(days: number): number {
  return Math.floor(days * 2 + 1e-9) / 2;
}

/** "YYYY-MM-DD" plus whole months, kept inside the month (31 Jan + 1 month = 28 or 29 Feb). */
export function addMonthsToDay(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const date = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d!, last)));
  return date.toISOString().slice(0, 10);
}

/** The number of days from `from` to `to`, both counted; 0 when `to` is earlier. */
export function dayCount(from: string, to: string): number {
  if (to < from) return 0;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export interface LeaveYearRule {
  leaveYear: HrLeaveYear;
  /** 1–12: the month a calendar leave year starts in. */
  startMonth: number;
}

export interface LeaveYear {
  /** Its first day: the `leave_year` of every ledger line in it. */
  start: string;
  end: string;
}

/**
 * The leave year `day` is in: the calendar's, from the first of the start
 * month; or the employee's own, from each anniversary of their joining day
 * (P20). A day before someone joined is in the year before their first.
 */
export function leaveYearOf(day: string, rule: LeaveYearRule, hireDate: string): LeaveYear {
  let start: string;
  if (rule.leaveYear === "hire_date") {
    const years = Number(day.slice(0, 4)) - Number(hireDate.slice(0, 4));
    start = addMonthsToDay(hireDate, years * 12);
    if (start > day) start = addMonthsToDay(hireDate, (years - 1) * 12);
  } else {
    const month = String(rule.startMonth).padStart(2, "0");
    start = `${day.slice(0, 4)}-${month}-01`;
    if (start > day) start = `${Number(day.slice(0, 4)) - 1}-${month}-01`;
  }
  return { start, end: addDays(addMonthsToDay(start, 12), -1) };
}

/** The leave year after or before `year`. */
export function shiftLeaveYear(year: LeaveYear, by: number): LeaveYear {
  const start = addMonthsToDay(year.start, by * 12);
  return { start, end: addDays(addMonthsToDay(start, 12), -1) };
}

export interface LeaveDayInput {
  from: string;
  to: string;
  /** The first day is taken from midday. */
  startsHalf: boolean;
  /** The last day is taken until midday. */
  endsHalf: boolean;
  /** The employee's working days, 0 = Sunday. */
  workDays: readonly number[];
  /** The holidays that count for the employee: their home branch's and every branch's. */
  holidays: ReadonlySet<string>;
}

/** Whether a day is one the employee would have worked: a working day and not a holiday. */
export function isLeaveDay(day: string, workDays: readonly number[], holidays: ReadonlySet<string>): boolean {
  return isWorkDay(day, workDays) && !holidays.has(day);
}

/**
 * The days a request takes (P21): working days only, holidays left out, a
 * half first or last day as 0.5. One day asked for as a half day is 0.5.
 */
export function countLeaveDays(input: LeaveDayInput): number {
  if (input.to < input.from) return 0;
  if (input.from === input.to) {
    if (!isLeaveDay(input.from, input.workDays, input.holidays)) return 0;
    return input.startsHalf || input.endsHalf ? 0.5 : 1;
  }
  let days = 0;
  for (const day of daysBetween(input.from, input.to)) {
    if (!isLeaveDay(day, input.workDays, input.holidays)) continue;
    const half = (day === input.from && input.startsHalf) || (day === input.to && input.endsHalf);
    days += half ? 0.5 : 1;
  }
  return days;
}

/** A leave type as the grant rules read it. */
export interface LeaveTypeRule {
  id: string;
  yearlyDays: number;
  accrual: LeaveAccrual;
  /** Null: every day left carries over. */
  carryOverMaxDays: number | null;
  allowNegative: boolean;
}

/** Whether a type keeps a balance at all: one with no yearly days is not limited. */
export function isLimited(type: Pick<LeaveTypeRule, "yearlyDays">): boolean {
  return type.yearlyDays > 0;
}

export interface Employment {
  hireDate: string;
  /** The last day employed, when the employment has ended. */
  endDate: string | null;
}

/** A grant or accrual line a year owes: what the ledger should hold by then. */
export interface DueGrant {
  kind: "grant" | "accrual";
  days: number;
  /** The day it is due on. */
  day: string;
  /** `grant:<employee>:<type>:<year>` or `accrual:<employee>:<type>:<year>:<month>`. */
  entryKey: string;
}

/**
 * The grant and accrual lines `year` owes a person for one type, due on or
 * before `asOf`. Upfront: one grant on the year's first day (or the joining
 * day), pro rata by the days employed in the year. Monthly: one line at the
 * start of each month employed, so the running total, rounded down to a half
 * day, is the yearly days × months employed ÷ 12. Zero-day lines are left out.
 */
export function dueGrants(employeeId: string, type: LeaveTypeRule, year: LeaveYear, employment: Employment, asOf: string): DueGrant[] {
  if (!isLimited(type)) return [];
  const employedFrom = employment.hireDate > year.start ? employment.hireDate : year.start;
  const employedTo = employment.endDate && employment.endDate < year.end ? employment.endDate : year.end;
  if (employedFrom > employedTo) return [];

  if (type.accrual === "upfront") {
    if (employedFrom > asOf) return [];
    const yearLength = dayCount(year.start, year.end);
    const employed = dayCount(employedFrom, employedTo);
    const days = employed >= yearLength ? type.yearlyDays : roundHalf((type.yearlyDays * employed) / yearLength);
    return days > 0 ? [{ kind: "grant", days, day: employedFrom, entryKey: `grant:${employeeId}:${type.id}:${year.start}` }] : [];
  }

  const lines: DueGrant[] = [];
  let months = 0;
  for (let index = 0; index < 12; index++) {
    const monthStart = addMonthsToDay(year.start, index);
    const monthEnd = addDays(addMonthsToDay(year.start, index + 1), -1);
    // A month counts when the person was employed on any day of it.
    if (monthEnd < employedFrom || monthStart > employedTo) continue;
    const due = monthStart > employedFrom ? monthStart : employedFrom;
    if (due > asOf) break;
    const before = floorHalf((type.yearlyDays * months) / 12);
    months += 1;
    const after = months === 12 ? type.yearlyDays : floorHalf((type.yearlyDays * months) / 12);
    if (after - before > 0) {
      lines.push({ kind: "accrual", days: after - before, day: due, entryKey: `accrual:${employeeId}:${type.id}:${year.start}:${index + 1}` });
    }
  }
  return lines;
}

/**
 * What a year's balance does at its end (P20): days left carry over, up to the
 * type's limit, and the rest expires; a balance below zero is carried whole.
 */
export function yearEndRollover(balance: number, carryOverMaxDays: number | null): { carry: number; expire: number } {
  if (balance <= 0) return { carry: balance, expire: 0 };
  const carry = carryOverMaxDays === null ? balance : Math.min(balance, carryOverMaxDays);
  return { carry, expire: balance - carry };
}

/** The ledger keys of a year's rollover: out of the old year, into the new one, and what expired. */
export function rolloverKeys(employeeId: string, typeId: string, oldYear: LeaveYear, newYear: LeaveYear) {
  return {
    out: `carry_out:${employeeId}:${typeId}:${oldYear.start}`,
    in: `carry_in:${employeeId}:${typeId}:${newYear.start}`,
    expire: `expire:${employeeId}:${typeId}:${oldYear.start}`,
  };
}

/** Whether two day ranges share a day. */
export function rangesOverlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/** Whether someone is employed on a day. */
export function employedOn(day: string, employment: Employment): boolean {
  return day >= employment.hireDate && day <= (employment.endDate ?? FAR_FUTURE);
}

/**
 * One thing to tell about a request (§4.5's `{ kind, params }` shape): a
 * blocking one refuses it, the rest are warnings the screen words itself.
 */
export interface LeaveProblem {
  kind:
    | "noWorkingDays"
    | "overlap"
    | "notEnough"
    | "belowZero"
    | "documentNeeded"
    | "notEmployed"
    | "crossesYear"
    | "payRunLocked"
    | "inactiveType";
  blocking: boolean;
  params?: Record<string, string | number>;
}

export interface LeaveCheckInput {
  days: number;
  type: LeaveTypeRule & { documentAfterDays: number | null; isActive: boolean };
  /** The balance of the request's leave year, with what is still to accrue by its last day. */
  available: number;
  /** Other pending or approved requests of the person that share a day. */
  overlapping: number;
  employedThroughout: boolean;
  /** The request's days fall in two leave years. */
  crossesYear: boolean;
  /** A pay run already approved covers some of the days. */
  lockedBy: string | null;
}

/** What stands in a request's way, blocking first. */
export function leaveProblems(input: LeaveCheckInput): LeaveProblem[] {
  const problems: LeaveProblem[] = [];
  if (!input.type.isActive) problems.push({ kind: "inactiveType", blocking: true });
  if (!input.employedThroughout) problems.push({ kind: "notEmployed", blocking: true });
  if (input.crossesYear) problems.push({ kind: "crossesYear", blocking: true });
  if (input.days <= 0) problems.push({ kind: "noWorkingDays", blocking: true });
  if (input.overlapping > 0) problems.push({ kind: "overlap", blocking: true, params: { count: input.overlapping } });
  if (input.lockedBy) problems.push({ kind: "payRunLocked", blocking: true, params: { number: input.lockedBy } });
  if (isLimited(input.type) && input.days > 0 && input.available - input.days < 0) {
    problems.push({
      kind: input.type.allowNegative ? "belowZero" : "notEnough",
      blocking: !input.type.allowNegative,
      params: { available: input.available, days: input.days },
    });
  }
  if (input.type.documentAfterDays !== null && input.days > input.type.documentAfterDays) {
    problems.push({ kind: "documentNeeded", blocking: false, params: { days: input.type.documentAfterDays } });
  }
  return problems;
}
