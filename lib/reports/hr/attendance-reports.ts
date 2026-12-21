import "server-only";

import * as z from "zod";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { entryWorkedMinutes, hoursOf, type AttendanceDay } from "@/lib/reports/hr/attendance-facts";
import { loadAttendance, reportPeople, timeEntriesOf, type HrReportPerson } from "@/lib/reports/hr/hr-report-data";
import { locationNames } from "@/lib/reports/report-names";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The HR group's attendance reports (docs/HRM_PLAN.md §4.16, W2-D): the
 * summary per person, every time entry, late and absent, overtime, and the
 * roster against the hours worked. All of them count through
 * lib/reports/hr/attendance-facts.ts, so they agree with one another; none
 * shows pay.
 */

const person = (people: Map<string, HrReportPerson>, id: string) => people.get(id);
const employeeCells = (row: HrReportPerson | undefined) => ({ employee: row?.name ?? "", employeeCode: row?.code ?? "" });
const EMPLOYEE_COLUMNS: ReportColumn[] = [
  { key: "employee", kind: "text" },
  { key: "employeeCode", kind: "text" },
];
const fileOf = (id: string) => `/hr/employees/${id}`;

/** A number cell's sum over the rows, two places. */
function sumOf(rows: readonly ReportRow[], key: string): number {
  return Math.round(rows.reduce((total, row) => total + (typeof row.cells[key] === "number" ? (row.cells[key] as number) : 0), 0) * 100) / 100;
}

function totalsOf(rows: readonly ReportRow[], keys: readonly string[]): Record<string, number> | null {
  return rows.length ? Object.fromEntries(keys.map((key) => [key, sumOf(rows, key)])) : null;
}

/** Each person's period: days expected and at work, late, early, absent, on leave, hours and overtime. */
export const hrAttendanceSummary = defineReport({
  key: "hr-attendance-summary",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const { people, days, weeks } = await loadAttendance(viewer, { from, to, locationId: input.locationId, now: clock.now });
    const byPerson = new Map<string, AttendanceDay[]>();
    for (const day of days) byPerson.set(day.employeeId, [...(byPerson.get(day.employeeId) ?? []), day]);
    const weekly = new Map<string, number>();
    for (const week of weeks) weekly.set(week.employeeId, (weekly.get(week.employeeId) ?? 0) + week.weeklyOvertimeMinutes);
    const all: ReportRow[] = people.map((entry) => {
      const own = byPerson.get(entry.id) ?? [];
      const count = (test: (day: AttendanceDay) => boolean) => own.filter(test).length;
      return {
        cells: {
          ...employeeCells(entry),
          branch: entry.homeName,
          expectedDays: count((day) => day.expected !== null),
          presentDays: count((day) => day.status === "present"),
          lateCount: count((day) => day.lateMinutes > 0),
          lateMinutes: own.reduce((total, day) => total + day.lateMinutes, 0),
          absentDays: count((day) => day.status === "absent"),
          leaveDays: count((day) => day.status === "leave"),
          hoursWorked: hoursOf(own.reduce((total, day) => total + day.workedMinutes, 0)),
          overtimeHours: hoursOf(own.reduce((total, day) => total + day.dailyOvertimeMinutes, 0) + (weekly.get(entry.id) ?? 0)),
        },
        href: fileOf(entry.id),
        style: count((day) => day.status === "absent") > 0 ? "warning" : undefined,
      };
    });
    const rows = all.filter((row) => Number(row.cells.expectedDays) > 0 || Number(row.cells.presentDays) > 0);
    return {
      ...resultFrame("hr-attendance-summary", input, viewer, clock),
      columns: [
        ...EMPLOYEE_COLUMNS,
        { key: "branch", kind: "text" },
        { key: "expectedDays", kind: "number" },
        { key: "presentDays", kind: "number" },
        { key: "lateCount", kind: "number" },
        { key: "lateMinutes", kind: "number" },
        { key: "absentDays", kind: "number" },
        { key: "leaveDays", kind: "number" },
        { key: "hoursWorked", kind: "number" },
        { key: "overtimeHours", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: totalsOf(rows, ["expectedDays", "presentDays", "lateCount", "lateMinutes", "absentDays", "leaveDays", "hoursWorked", "overtimeHours"]),
      notes: [{ key: "reports.notes.hrAttendance" }],
      totalRows: rows.length,
    };
  },
});

/** The timesheet word of an entry: not confirmed, paid, approved or changed by hand, the first that holds. */
function timesheetWord(entry: { unconfirmed: boolean; payRunId: string | null; approvedAt: Date | null; edited: boolean }): string | null {
  if (entry.unconfirmed) return "reports.values.hrTs_unconfirmed";
  if (entry.payRunId) return "reports.values.hrTs_paid";
  if (entry.approvedAt) return "reports.values.hrTs_approved";
  if (entry.edited) return "reports.values.hrTs_edited";
  return null;
}

/** Every time entry of the period, newest first, with its breaks, hours, status and where it came from. */
export const hrTimeEntries = defineReport({
  key: "hr-time-entries",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const people = await reportPeople(viewer, input.locationId, { from, to });
    const byId = new Map(people.map((entry) => [entry.id, entry]));
    const rules = normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr);
    const entries = (await timeEntriesOf(viewer, input.locationId, [...byId.keys()], from, to)).reverse();
    const branches = await locationNames(entries.map((entry) => entry.locationId));
    const rows: ReportRow[] = entries.map((entry) => {
      const breaks = entry.breaks.reduce((total, span) => total + Math.max(0, ((span.endsAt ?? entry.clockOutAt ?? clock.now).getTime() - span.startsAt.getTime()) / 60_000), 0);
      const word = timesheetWord(entry);
      return {
        cells: {
          day: entry.day,
          ...employeeCells(person(byId, entry.employeeId)),
          branch: branches.get(entry.locationId) ?? "",
          clockIn: entry.clockInAt.toISOString(),
          clockOut: entry.clockOutAt?.toISOString() ?? null,
          breakMinutes: Math.floor(breaks),
          hoursWorked: hoursOf(entryWorkedMinutes(entry, rules)),
          status: `reports.values.hrEntry_${entry.status}`,
          source: `reports.values.hrSource_${entry.inSource}`,
          timesheet: word,
        },
        translate: word ? ["status", "source", "timesheet"] : ["status", "source"],
        href: fileOf(entry.employeeId),
        style: entry.status === "missing_out" || entry.unconfirmed ? "warning" : undefined,
      };
    });
    return {
      ...resultFrame("hr-time-entries", input, viewer, clock),
      columns: [
        { key: "day", kind: "day" },
        ...EMPLOYEE_COLUMNS,
        { key: "branch", kind: "text" },
        { key: "clockIn", kind: "datetime" },
        { key: "clockOut", kind: "datetime" },
        { key: "breakMinutes", kind: "number" },
        { key: "hoursWorked", kind: "number" },
        { key: "status", kind: "text" },
        { key: "source", kind: "text" },
        { key: "timesheet", kind: "text" },
      ],
      rows: rows.slice(0, input.limit),
      totals: totalsOf(rows, ["breakMinutes", "hoursWorked"]),
      notes: [{ key: "reports.notes.hours", values: { timezone: clock.timezone } }, { key: "reports.notes.hrTimeEntries" }],
      totalRows: rows.length,
    };
  },
});

/** Late arrivals, early leaving and absences: each one by day, or each person's count. */
export const hrLateAbsence = defineReport({
  key: "hr-late-absence",
  params: z.object({ groupBy: z.enum(["day", "employee"]).default("day") }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const { people, days } = await loadAttendance(viewer, { from, to, locationId: input.locationId, now: clock.now });
    const byId = new Map(people.map((entry) => [entry.id, entry]));
    const missed = days.filter((day) => day.lateMinutes > 0 || day.earlyMinutes > 0 || day.status === "absent");
    if (input.params.groupBy === "employee") {
      const rows: ReportRow[] = people.flatMap((entry) => {
        const own = missed.filter((day) => day.employeeId === entry.id);
        if (own.length === 0) return [];
        return [
          {
            cells: {
              ...employeeCells(entry),
              branch: entry.homeName,
              lateCount: own.filter((day) => day.lateMinutes > 0).length,
              lateMinutes: own.reduce((total, day) => total + day.lateMinutes, 0),
              earlyCount: own.filter((day) => day.earlyMinutes > 0).length,
              earlyMinutes: own.reduce((total, day) => total + day.earlyMinutes, 0),
              absentDays: own.filter((day) => day.status === "absent").length,
            },
            href: fileOf(entry.id),
          },
        ];
      });
      return {
        ...resultFrame("hr-late-absence", input, viewer, clock),
        columns: [
          ...EMPLOYEE_COLUMNS,
          { key: "branch", kind: "text" },
          { key: "lateCount", kind: "number" },
          { key: "lateMinutes", kind: "number" },
          { key: "earlyCount", kind: "number" },
          { key: "earlyMinutes", kind: "number" },
          { key: "absentDays", kind: "number" },
        ],
        rows: rows.slice(0, input.limit),
        totals: totalsOf(rows, ["lateCount", "lateMinutes", "earlyCount", "earlyMinutes", "absentDays"]),
        notes: [{ key: "reports.notes.hrLateAbsence" }],
        totalRows: rows.length,
      };
    }
    const branches = await locationNames(missed.map((day) => day.locationId));
    const events = missed
      .flatMap((day) => [
        ...(day.status === "absent" ? [{ day, event: "absent", minutes: null as number | null }] : []),
        ...(day.lateMinutes > 0 ? [{ day, event: "late", minutes: day.lateMinutes as number | null }] : []),
        ...(day.earlyMinutes > 0 ? [{ day, event: "early", minutes: day.earlyMinutes as number | null }] : []),
      ])
      .sort((a, b) => b.day.day.localeCompare(a.day.day) || (byId.get(a.day.employeeId)?.name ?? "").localeCompare(byId.get(b.day.employeeId)?.name ?? ""));
    const rows: ReportRow[] = events.map(({ day, event, minutes }) => ({
      cells: {
        day: day.day,
        ...employeeCells(byId.get(day.employeeId)),
        branch: branches.get(day.locationId) ?? "",
        attendanceEvent: `reports.values.hrEvent_${event}`,
        minutes,
        shiftStart: day.firstShiftStart?.toISOString() ?? null,
      },
      translate: ["attendanceEvent"],
      href: fileOf(day.employeeId),
      style: event === "absent" ? "warning" : undefined,
    }));
    return {
      ...resultFrame("hr-late-absence", input, viewer, clock),
      columns: [
        { key: "day", kind: "day" },
        ...EMPLOYEE_COLUMNS,
        { key: "branch", kind: "text" },
        { key: "attendanceEvent", kind: "text" },
        { key: "minutes", kind: "number" },
        { key: "shiftStart", kind: "datetime" },
      ],
      rows: rows.slice(0, input.limit),
      totals: totalsOf(rows, ["minutes"]),
      notes: [{ key: "reports.notes.hrLateAbsence" }],
      totalRows: rows.length,
    };
  },
});

/** Overtime hours: each person's weeks (daily and weekly overtime), or each day's daily overtime. */
export const hrOvertime = defineReport({
  key: "hr-overtime",
  params: z.object({ groupBy: z.enum(["week", "day"]).default("week") }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const { settings, people, days, weeks } = await loadAttendance(viewer, { from, to, locationId: input.locationId, now: clock.now });
    const byId = new Map(people.map((entry) => [entry.id, entry]));
    const off = settings.overtime.dailyAfterHours === null && settings.overtime.weeklyAfterHours === null;
    const notes = [{ key: off ? "reports.notes.hrOvertimeOff" : "reports.notes.hrOvertime" }];
    if (input.params.groupBy === "day") {
      const rows: ReportRow[] = days
        .filter((day) => day.dailyOvertimeMinutes > 0)
        .sort((a, b) => b.day.localeCompare(a.day) || (byId.get(a.employeeId)?.name ?? "").localeCompare(byId.get(b.employeeId)?.name ?? ""))
        .map((day) => ({
          cells: { day: day.day, ...employeeCells(byId.get(day.employeeId)), hoursWorked: hoursOf(day.workedMinutes), overtimeHours: hoursOf(day.dailyOvertimeMinutes) },
          href: fileOf(day.employeeId),
        }));
      return {
        ...resultFrame("hr-overtime", input, viewer, clock),
        columns: [{ key: "day", kind: "day" }, ...EMPLOYEE_COLUMNS, { key: "hoursWorked", kind: "number" }, { key: "overtimeHours", kind: "number" }],
        rows: rows.slice(0, input.limit),
        totals: totalsOf(rows, ["hoursWorked", "overtimeHours"]),
        notes,
        totalRows: rows.length,
      };
    }
    const rows: ReportRow[] = weeks
      .filter((week) => week.dailyOvertimeMinutes + week.weeklyOvertimeMinutes > 0)
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart) || (byId.get(a.employeeId)?.name ?? "").localeCompare(byId.get(b.employeeId)?.name ?? ""))
      .map((week) => ({
        cells: {
          week: week.weekStart,
          ...employeeCells(byId.get(week.employeeId)),
          hoursWorked: hoursOf(week.workedMinutes),
          dailyOvertime: hoursOf(week.dailyOvertimeMinutes),
          weeklyOvertime: hoursOf(week.weeklyOvertimeMinutes),
          overtimeHours: hoursOf(week.dailyOvertimeMinutes + week.weeklyOvertimeMinutes),
        },
        href: fileOf(week.employeeId),
      }));
    return {
      ...resultFrame("hr-overtime", input, viewer, clock),
      columns: [
        { key: "week", kind: "day" },
        ...EMPLOYEE_COLUMNS,
        { key: "hoursWorked", kind: "number" },
        { key: "dailyOvertime", kind: "number" },
        { key: "weeklyOvertime", kind: "number" },
        { key: "overtimeHours", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: totalsOf(rows, ["hoursWorked", "dailyOvertime", "weeklyOvertime", "overtimeHours"]),
      notes,
      totalRows: rows.length,
    };
  },
});

/** Each person's rostered hours against the hours they worked. */
export const hrRosterVsActual = defineReport({
  key: "hr-roster-vs-actual",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const { people, days } = await loadAttendance(viewer, { from, to, locationId: input.locationId, now: clock.now });
    const rows: ReportRow[] = people.flatMap((entry) => {
      const own = days.filter((day) => day.employeeId === entry.id);
      const shifts = own.reduce((total, day) => total + day.shifts, 0);
      const scheduled = own.reduce((total, day) => total + day.scheduledMinutes, 0);
      const worked = own.reduce((total, day) => total + day.workedMinutes, 0);
      if (shifts === 0 && worked === 0) return [];
      return [
        {
          cells: {
            ...employeeCells(entry),
            branch: entry.homeName,
            shifts,
            scheduledHours: hoursOf(scheduled),
            hoursWorked: hoursOf(worked),
            hoursDifference: hoursOf(worked - scheduled),
            outsideHours: hoursOf(own.reduce((total, day) => total + day.outsideMinutes, 0)),
            absentDays: own.filter((day) => day.status === "absent" && day.expected === "shift").length,
          },
          href: fileOf(entry.id),
          style: worked < scheduled ? "warning" : undefined,
        },
      ];
    });
    return {
      ...resultFrame("hr-roster-vs-actual", input, viewer, clock),
      columns: [
        ...EMPLOYEE_COLUMNS,
        { key: "branch", kind: "text" },
        { key: "shifts", kind: "number" },
        { key: "scheduledHours", kind: "number" },
        { key: "hoursWorked", kind: "number" },
        { key: "hoursDifference", kind: "number" },
        { key: "outsideHours", kind: "number" },
        { key: "absentDays", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: totalsOf(rows, ["shifts", "scheduledHours", "hoursWorked", "hoursDifference", "outsideHours", "absentDays"]),
      notes: [{ key: "reports.notes.hrRosterVsActual" }],
      totalRows: rows.length,
    };
  },
});
