import "server-only";

import { and, gte, inArray, lte, ne } from "drizzle-orm";
import { addDays } from "@/lib/dates/business-time";
import type { TimeEntryView } from "@/lib/hr/attendance";
import type { WeekResult } from "@/lib/hr/attendance-rules";
import { weekStart } from "@/lib/hr/hr-time";
import type { PayFrequency, PayRunWarning } from "@/lib/hr/hr-values";
import {
  checkLabour,
  labourHoursRulesOn,
  minimumWageWarning,
  paidHoursForWage,
  payRunHourWarnings,
  weekHourWarnings,
  type LabourPayDay,
  type LabourPerson,
  type LabourSpan,
  type LabourWarning,
} from "@/lib/hr/labour-rules";
import type { PayCalcResult } from "@/lib/hr/pay-calc";
import { paidMinutes, type CheckShift } from "@/lib/hr/roster-rules";
import { employees, hrShifts } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Where the labour-law reminders of lib/hr/labour-rules.ts (P35) meet the
 * data: the roster's check (§4.5), the timesheets (§4.4) and the pay run's
 * draft (§4.7 step 11). Each reads only what a set rule needs (a date of
 * birth only for the under-18 limit) and adds warnings, never a refusal.
 */

/** The names, and with the under-18 limit set the dates of birth, of these people. */
export async function labourPeopleOf(executor: Executor, ids: readonly string[], settings: HrSettings): Promise<Map<string, LabourPerson>> {
  if (ids.length === 0) return new Map();
  const wantsBirth = settings.labourRules.minorMaxDailyHours !== null;
  const rows = await executor
    .select({ _id: employees._id, name: employees.name, dateOfBirth: employees.dateOfBirth })
    .from(employees)
    .where(inArray(employees._id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row._id, { name: row.name, dateOfBirth: wantsBirth ? row.dateOfBirth : null }]));
}

/** A roster candidate: a shift as the check reads it, with its break when the caller is changing it. */
export type LabourCandidate = CheckShift & { breakMinutes?: number };

/**
 * The labour warnings of the roster's candidates (a new shift, a change, a
 * week's drafts): their days and weeks with every other shift of the same
 * people that is not cancelled, at any branch and draft or published, and the
 * shifts either side for the rest between them. Nothing while no hours rule
 * is set.
 */
export async function rosterLabourIssues(executor: Executor, candidates: readonly LabourCandidate[], hr?: HrSettings): Promise<LabourWarning[]> {
  const live = candidates.filter((shift) => shift.status !== "cancelled");
  if (live.length === 0) return [];
  const settings = hr ?? normalizeHrSettings((await getSettingsLean()).hr);
  if (!labourHoursRulesOn(settings.labourRules)) return [];
  const employeeIds = [...new Set(live.map((shift) => shift.employeeId))];
  const days = live.map((shift) => shift.day).sort();
  // Whole weeks for the weekly limit, and a day either side for the rest.
  const from = addDays(weekStart(days[0]!, settings.weekStartsOn), -1);
  const to = addDays(weekStart(days[days.length - 1]!, settings.weekStartsOn), 7);
  const rows = await executor
    .select({
      _id: hrShifts._id,
      employeeId: hrShifts.employeeId,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      breakMinutes: hrShifts.breakMinutes,
    })
    .from(hrShifts)
    .where(and(inArray(hrShifts.employeeId, employeeIds), gte(hrShifts.day, from), lte(hrShifts.day, to), ne(hrShifts.status, "cancelled")));
  const byId = new Map(rows.map((row) => [row._id, row]));
  const focus = new Set(live.map((shift) => shift._id));
  const spans: LabourSpan[] = rows
    .filter((row) => !focus.has(row._id))
    .map((row) => ({ id: row._id, employeeId: row.employeeId, day: row.day, startsAt: row.startsAt, endsAt: row.endsAt, workedMinutes: paidMinutes(row), breakMinutes: row.breakMinutes, focus: false }));
  for (const shift of live) {
    // A change is checked as it will be: its new times and break, its stored break otherwise.
    const breakMinutes = shift.breakMinutes ?? byId.get(shift._id)?.breakMinutes ?? 0;
    spans.push({
      id: shift._id,
      employeeId: shift.employeeId,
      day: shift.day,
      startsAt: shift.startsAt,
      endsAt: shift.endsAt,
      workedMinutes: paidMinutes({ startsAt: shift.startsAt, endsAt: shift.endsAt, breakMinutes }),
      breakMinutes,
      focus: true,
    });
  }
  return checkLabour({
    spans,
    people: await labourPeopleOf(executor, employeeIds, settings),
    rules: settings.labourRules,
    weekStartsOn: settings.weekStartsOn,
  });
}

/**
 * One person's labour warnings on a timesheet: days, rest, breaks and the
 * under-18 limit from their closed entries of the period, the weekly limit
 * from the period's weeks (which count the days before it that share its
 * first week).
 */
export function timesheetLabourWarnings(input: {
  employeeId: string;
  person: LabourPerson;
  entries: readonly TimeEntryView[];
  weeks: readonly WeekResult[];
  settings: HrSettings;
}): LabourWarning[] {
  const rules = input.settings.labourRules;
  if (!labourHoursRulesOn(rules)) return [];
  const spans: LabourSpan[] = input.entries
    .filter((entry) => entry.status === "closed" && entry.clockOutAt)
    .map((entry) => ({
      id: entry.id,
      employeeId: input.employeeId,
      day: entry.day,
      startsAt: entry.clockInAt,
      endsAt: entry.clockOutAt!,
      workedMinutes: entry.workedMinutes,
      breaks: entry.breaks,
    }));
  return [
    ...checkLabour({
      spans,
      people: new Map([[input.employeeId, input.person]]),
      rules: { ...rules, maxWeeklyHours: null },
      weekStartsOn: input.settings.weekStartsOn,
    }),
    ...weekHourWarnings({ employeeId: input.employeeId, employee: input.person.name, weeks: input.weeks, rules }),
  ];
}

/** A warning as a pay run keeps it (`pay_run_lines.warnings`): the kind, whose, and the facts to word it. */
function asPayRunWarning(found: LabourWarning): PayRunWarning {
  return { kind: found.kind, employeeId: found.employeeId, params: found.params };
}

/**
 * A pay run line's labour warnings (§4.7 step 11): the hours rules summed up
 * over its paid days, and the minimum wage on gross pay ÷ the hours paid.
 */
export function payLineLabourWarnings(input: {
  employeeId: string;
  person: LabourPerson;
  frequency: PayFrequency;
  days: readonly LabourPayDay[];
  result: Pick<PayCalcResult, "payType" | "gross" | "workedMinutes" | "daysPaid" | "daysInPeriod">;
  settings: HrSettings;
}): PayRunWarning[] {
  const { settings, result } = input;
  const found = payRunHourWarnings({
    employeeId: input.employeeId,
    name: input.person.name,
    dateOfBirth: input.person.dateOfBirth,
    days: input.days,
    rules: settings.labourRules,
    weekStartsOn: settings.weekStartsOn,
  });
  const wage = minimumWageWarning({
    employeeId: input.employeeId,
    name: input.person.name,
    gross: result.gross,
    hours: paidHoursForWage({
      payType: result.payType,
      frequency: input.frequency,
      weeklyHours: settings.weeklyHours,
      workedMinutes: result.workedMinutes,
      daysPaid: result.daysPaid,
      daysInPeriod: result.daysInPeriod,
    }),
    minimum: settings.labourRules.minimumHourlyWage,
  });
  if (wage) found.push(wage);
  return found.map(asPayRunWarning);
}
