import { addDays } from "@/lib/dates/business-time";
import { monthlyStandardHours, weekStart } from "@/lib/hr/hr-time";
import type { PayFrequency, PayType, WeekDay } from "@/lib/hr/hr-values";
import type { HrLabourRules } from "@/lib/settings/sections/hr";

/**
 * The labour-law reminders (docs/HRM_PLAN.md P35, §4.14): the most hours a day
 * and a week, the least rest between two shifts, a break due after so many
 * hours, the lowest hourly wage and the most hours a day for someone under 18.
 * Each is off until Settings → HR → Rules sets it, and each only warns: a
 * busy day must never stop a roster, a timesheet or a pay run. The owner
 * knows their country's law; posify reminds.
 *
 * What a check finds comes back as `{ kind, params, message }`, the shape the
 * roster's publish dialog, the timesheets and the pay run already show
 * (§4.5): every kind starts with `labour_` and is worded from
 * `hr.rules.warnings.<kind>` (components/hr/labour-warning-text.ts), with
 * `message` as the English fallback.
 *
 * - The roster and the timesheets read work as spans: a shift (its paid
 *   minutes, its planned break) or a time entry (its worked minutes, its
 *   breaks as taken). A day is the day a span starts on (P14), a week starts
 *   on Settings → HR "Week starts on" (P18).
 * - The pay run reads its paid days only (no times), so it gets the hours
 *   rules summed up per person, and the minimum wage: gross pay ÷ the hours
 *   paid, a monthly rate's hours being the month's standard hours (§4.14).
 *
 * Pure and client-safe.
 */

export const LABOUR_WARNING_KINDS = [
  /** More hours on one day than `maxDailyHours`. */
  "labour_daily_hours",
  /** More hours in one week than `maxWeeklyHours`. */
  "labour_weekly_hours",
  /** Less time between two shifts than `minRestHours`. */
  "labour_rest",
  /** Longer than `breakRequiredAfterHours` without a break. */
  "labour_break",
  /** Someone under 18 on more hours a day than `minorMaxDailyHours`. */
  "labour_minor_hours",
  /** A pay run: days over the daily limit, summed up. */
  "labour_days_over",
  /** A pay run: weeks over the weekly limit, summed up. */
  "labour_weeks_over",
  /** A pay run: days over the under-18 limit, summed up. */
  "labour_minor_days_over",
  /** A pay run: gross pay ÷ paid hours under `minimumHourlyWage`. */
  "labour_minimum_wage",
] as const;
export type LabourWarningKind = (typeof LABOUR_WARNING_KINDS)[number];

export interface LabourWarning {
  kind: LabourWarningKind;
  params: Record<string, string | number>;
  /** The same in English, for a screen without the words. */
  message: string;
  employeeId?: string;
  day?: string;
  shiftId?: string;
}

/** Whether a warning's kind is one of these (the screens word it from `hr.rules.warnings.*`). */
export function isLabourWarningKind(kind: string): kind is LabourWarningKind {
  return (LABOUR_WARNING_KINDS as readonly string[]).includes(kind);
}

/** The English words of each kind, `{placeholders}` as in the locale files. */
export const LABOUR_WARNING_FALLBACK: Record<LabourWarningKind, string> = {
  labour_daily_hours: "{employee} works {hours} h on {day}, over the limit of {limit} h a day",
  labour_weekly_hours: "{employee} works {hours} h in the week of {week}, over the limit of {limit} h a week",
  labour_rest: "{employee} rests only {hours} h before the shift on {day}; the rule is at least {limit} h",
  labour_break: "{employee} works {hours} h without a break on {day}; a break is due after {limit} h",
  labour_minor_hours: "{employee} is under 18 and works {hours} h on {day}, over the limit of {limit} h a day",
  labour_days_over: "{name} worked over {limit} h a day on {count} days (at most {hours} h)",
  labour_weeks_over: "{name} worked over {limit} h a week in {count} weeks (at most {hours} h)",
  labour_minor_days_over: "{name} is under 18 and worked over {limit} h a day on {count} days (at most {hours} h)",
  labour_minimum_wage: "{name} earns {rate} an hour on this run, under the minimum wage of {minimum}",
};

/** The English sentence of a warning: its fallback with the params filled in. */
export function labourMessage(kind: LabourWarningKind, params: Record<string, string | number>): string {
  return LABOUR_WARNING_FALLBACK[kind].replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

function warning(kind: LabourWarningKind, params: Record<string, string | number>, extra: Pick<LabourWarning, "employeeId" | "day" | "shiftId"> = {}): LabourWarning {
  return { kind, params, message: labourMessage(kind, params), ...extra };
}

/** Whether any of the rules is set. */
export function labourRulesOn(rules: HrLabourRules): boolean {
  return Object.values(rules).some((value) => value !== null);
}

/** Whether a rule that reads hours of work (not the wage) is set: only then do the roster and the timesheets look. */
export function labourHoursRulesOn(rules: HrLabourRules): boolean {
  return (
    rules.maxDailyHours !== null ||
    rules.maxWeeklyHours !== null ||
    rules.minRestHours !== null ||
    rules.breakRequiredAfterHours !== null ||
    rules.minorMaxDailyHours !== null
  );
}

/** Hours from minutes, to two places: 9.5, 10.25. */
export function hoursOf(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}

/** Someone's age in whole years on `day`, from a date of birth ("YYYY-MM-DD"); null without one. */
export function ageOn(dateOfBirth: string | null | undefined, day: string): number | null {
  if (!dateOfBirth || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) return null;
  const [by, bm, bd] = dateOfBirth.split("-").map(Number);
  const [y, m, d] = day.split("-").map(Number);
  let age = y! - by!;
  if (m! < bm! || (m === bm && d! < bd!)) age -= 1;
  return age;
}

/** Whether someone is under 18 on `day`; false without a date of birth. */
export function isMinorOn(dateOfBirth: string | null | undefined, day: string): boolean {
  const age = ageOn(dateOfBirth, day);
  return age !== null && age < 18;
}

// ---------------------------------------------------------------------------
// Spans: the roster's shifts and the timesheets' entries

/** What the rules know of a person. */
export interface LabourPerson {
  name: string;
  /** Read only for the under-18 limit. */
  dateOfBirth: string | null;
}

/** A shift or a time entry. */
export interface LabourSpan {
  id: string;
  employeeId: string;
  /** The day it starts on, on its branch's clock. */
  day: string;
  startsAt: Date | string;
  endsAt: Date | string;
  /** The minutes worked: a shift's paid minutes, an entry's worked minutes. */
  workedMinutes: number;
  /** The breaks as taken (an entry); a shift's break has no time of its own. */
  breaks?: ReadonlyArray<{ startsAt: Date | string; endsAt: Date | string | null }>;
  /** A shift's planned break in minutes; it counts as taken in time. */
  breakMinutes?: number;
  /** Whether a warning may name it; others only count towards a day or a week (the week's other shifts). */
  focus?: boolean;
}

export interface LabourCheckInput {
  spans: readonly LabourSpan[];
  people: ReadonlyMap<string, LabourPerson>;
  rules: HrLabourRules;
  weekStartsOn: WeekDay;
}

const ms = (value: Date | string) => new Date(value).getTime();

/** The longest stretch of a span without a break, in minutes. */
export function longestStretch(span: Pick<LabourSpan, "startsAt" | "endsAt" | "breaks" | "breakMinutes">): number {
  const start = ms(span.startsAt);
  const end = ms(span.endsAt);
  if (end <= start) return 0;
  // A shift's planned break: it is somewhere in the shift, so the shift is not one long stretch.
  if ((span.breakMinutes ?? 0) > 0 && !(span.breaks && span.breaks.length > 0)) return 0;
  const breaks = (span.breaks ?? [])
    .map((entry) => ({ from: Math.max(start, ms(entry.startsAt)), to: Math.min(end, entry.endsAt ? ms(entry.endsAt) : end) }))
    .filter((entry) => entry.to > entry.from)
    .sort((a, b) => a.from - b.from);
  let longest = 0;
  let cursor = start;
  for (const entry of breaks) {
    longest = Math.max(longest, entry.from - cursor);
    cursor = Math.max(cursor, entry.to);
  }
  longest = Math.max(longest, end - cursor);
  return Math.round(longest / 60_000);
}

/**
 * The labour warnings of some shifts or time entries: each day and week of a
 * person over the limits, each short rest between two of their spans, each
 * long stretch without a break, and for someone under 18 each day over their
 * limit. Only a day, a week, a rest or a span that holds a span in focus is
 * reported (all are in focus unless one says otherwise); the others only add
 * up. In the order of the people's spans.
 */
export function checkLabour(input: LabourCheckInput): LabourWarning[] {
  const { rules } = input;
  const found: LabourWarning[] = [];
  if (!labourHoursRulesOn(rules)) return found;
  const byPerson = new Map<string, LabourSpan[]>();
  for (const span of input.spans) byPerson.set(span.employeeId, [...(byPerson.get(span.employeeId) ?? []), span]);
  const inFocus = (span: LabourSpan) => span.focus !== false;

  for (const [employeeId, own] of byPerson) {
    const spans = [...own].sort((a, b) => ms(a.startsAt) - ms(b.startsAt) || a.id.localeCompare(b.id));
    const person = input.people.get(employeeId);
    const employee = person?.name ?? "";

    // A day: its spans' worked minutes together.
    const days = new Map<string, { minutes: number; focus: LabourSpan | null }>();
    for (const span of spans) {
      const entry = days.get(span.day) ?? { minutes: 0, focus: null };
      entry.minutes += span.workedMinutes;
      if (!entry.focus && inFocus(span)) entry.focus = span;
      days.set(span.day, entry);
    }
    for (const [day, entry] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      if (!entry.focus) continue;
      const extra = { employeeId, day, shiftId: entry.focus.id };
      if (rules.maxDailyHours !== null && entry.minutes > rules.maxDailyHours * 60) {
        found.push(warning("labour_daily_hours", { employee, day, hours: hoursOf(entry.minutes), limit: rules.maxDailyHours }, extra));
      }
      if (rules.minorMaxDailyHours !== null && entry.minutes > rules.minorMaxDailyHours * 60 && isMinorOn(person?.dateOfBirth, day)) {
        found.push(warning("labour_minor_hours", { employee, day, hours: hoursOf(entry.minutes), limit: rules.minorMaxDailyHours }, extra));
      }
    }

    // A week: from Settings → HR "Week starts on".
    if (rules.maxWeeklyHours !== null) {
      const weeks = new Map<string, { minutes: number; focus: LabourSpan | null }>();
      for (const span of spans) {
        const week = weekStart(span.day, input.weekStartsOn);
        const entry = weeks.get(week) ?? { minutes: 0, focus: null };
        entry.minutes += span.workedMinutes;
        if (!entry.focus && inFocus(span)) entry.focus = span;
        weeks.set(week, entry);
      }
      for (const [week, entry] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
        if (!entry.focus || entry.minutes <= rules.maxWeeklyHours * 60) continue;
        found.push(
          warning(
            "labour_weekly_hours",
            { employee, week, weekEnd: addDays(week, 6), hours: hoursOf(entry.minutes), limit: rules.maxWeeklyHours },
            { employeeId, day: week, shiftId: entry.focus.id },
          ),
        );
      }
    }

    // Rest: from the end of one span to the start of the next (an overlap is the roster's own blocking issue).
    if (rules.minRestHours !== null) {
      for (let index = 1; index < spans.length; index += 1) {
        const before = spans[index - 1]!;
        const after = spans[index]!;
        if (!inFocus(before) && !inFocus(after)) continue;
        const gap = Math.round((ms(after.startsAt) - ms(before.endsAt)) / 60_000);
        if (gap < 0 || gap >= rules.minRestHours * 60) continue;
        const named = inFocus(after) ? after : before;
        found.push(warning("labour_rest", { employee, day: after.day, hours: hoursOf(gap), limit: rules.minRestHours }, { employeeId, day: after.day, shiftId: named.id }));
      }
    }

    // A break due after so many hours of work in one stretch.
    if (rules.breakRequiredAfterHours !== null) {
      for (const span of spans) {
        if (!inFocus(span)) continue;
        const stretch = longestStretch(span);
        if (stretch <= rules.breakRequiredAfterHours * 60) continue;
        found.push(warning("labour_break", { employee, day: span.day, hours: hoursOf(stretch), limit: rules.breakRequiredAfterHours }, { employeeId, day: span.day, shiftId: span.id }));
      }
    }
  }
  return found;
}

/**
 * The weekly limit read from weeks already added up (a timesheet's weeks
 * count the days before the period that share its first week).
 */
export function weekHourWarnings(input: {
  employeeId: string;
  employee: string;
  weeks: ReadonlyArray<{ weekStart: string; workedMinutes: number }>;
  rules: HrLabourRules;
}): LabourWarning[] {
  const limit = input.rules.maxWeeklyHours;
  if (limit === null) return [];
  return input.weeks
    .filter((week) => week.workedMinutes > limit * 60)
    .map((week) =>
      warning(
        "labour_weekly_hours",
        { employee: input.employee, week: week.weekStart, weekEnd: addDays(week.weekStart, 6), hours: hoursOf(week.workedMinutes), limit },
        { employeeId: input.employeeId, day: week.weekStart },
      ),
    );
}

// ---------------------------------------------------------------------------
// A pay run

/** A paid day as the pay run reads it (lib/hr/pay-calc.ts `PayDayTime`). */
export interface LabourPayDay {
  day: string;
  workedMinutes: number;
}

/**
 * A person's days on a pay run measured against the hours rules, summed up:
 * how many days and weeks went over, and the most hours of any. Rest and
 * breaks need times, which a pay run does not carry: the timesheet shows them.
 */
export function payRunHourWarnings(input: {
  employeeId: string;
  name: string;
  dateOfBirth: string | null;
  days: readonly LabourPayDay[];
  rules: HrLabourRules;
  weekStartsOn: WeekDay;
}): LabourWarning[] {
  const { rules, employeeId, name } = input;
  const found: LabourWarning[] = [];
  const worked = input.days.filter((day) => day.workedMinutes > 0);
  const over = (limitHours: number | null, days: readonly LabourPayDay[]) =>
    limitHours === null ? [] : days.filter((day) => day.workedMinutes > limitHours * 60);
  const most = (days: readonly { workedMinutes: number }[]) => hoursOf(Math.max(...days.map((day) => day.workedMinutes)));

  const daily = over(rules.maxDailyHours, worked);
  if (daily.length > 0) found.push(warning("labour_days_over", { name, count: daily.length, limit: rules.maxDailyHours!, hours: most(daily) }, { employeeId }));

  if (rules.maxWeeklyHours !== null) {
    const weeks = new Map<string, number>();
    for (const day of worked) {
      const week = weekStart(day.day, input.weekStartsOn);
      weeks.set(week, (weeks.get(week) ?? 0) + day.workedMinutes);
    }
    const heavy = [...weeks.values()].filter((minutes) => minutes > rules.maxWeeklyHours! * 60).map((minutes) => ({ workedMinutes: minutes }));
    if (heavy.length > 0) found.push(warning("labour_weeks_over", { name, count: heavy.length, limit: rules.maxWeeklyHours, hours: most(heavy) }, { employeeId }));
  }

  const minor = over(rules.minorMaxDailyHours, worked).filter((day) => isMinorOn(input.dateOfBirth, day.day));
  if (minor.length > 0) {
    found.push(warning("labour_minor_days_over", { name, count: minor.length, limit: rules.minorMaxDailyHours!, hours: most(minor) }, { employeeId }));
  }
  return found;
}

/** The hours a pay run line pays for, as the minimum wage reads them (§4.14). Null when there are none to divide by. */
export function paidHoursForWage(input: {
  payType: PayType;
  frequency: PayFrequency;
  weeklyHours: number;
  workedMinutes: number;
  daysPaid: number;
  daysInPeriod: number;
}): number | null {
  if (input.payType !== "monthly") return input.workedMinutes > 0 ? input.workedMinutes / 60 : null;
  // A monthly rate pays the period's standard hours, for the days it pays.
  const standard =
    input.frequency === "monthly" ? monthlyStandardHours(input.weeklyHours) : input.frequency === "biweekly" ? input.weeklyHours * 2 : input.weeklyHours;
  if (input.daysInPeriod <= 0 || input.daysPaid <= 0) return null;
  return (standard * Math.min(input.daysPaid, input.daysInPeriod)) / input.daysInPeriod;
}

/**
 * The minimum-wage warning of a pay run line, or null: gross pay ÷ paid
 * hours under the minimum. `rate` and `minimum` are money, for the screen to
 * write in the business's currency.
 */
export function minimumWageWarning(input: {
  employeeId: string;
  name: string;
  gross: number;
  hours: number | null;
  minimum: number | null;
}): LabourWarning | null {
  if (input.minimum === null || input.hours === null || input.hours <= 0 || input.gross <= 0) return null;
  const rate = Math.round((input.gross / input.hours) * 100) / 100;
  if (rate >= input.minimum) return null;
  return warning("labour_minimum_wage", { name: input.name, rate, minimum: input.minimum }, { employeeId: input.employeeId });
}
