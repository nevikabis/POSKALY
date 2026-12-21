import type { Translate } from "@/lib/accounting/statements/statement-text";
import { safeFilename, type ExportColumn, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import type { DayView, TimeEntryView } from "@/lib/hr/attendance";
import type { AttendanceTotals, DayStatus, WeekResult } from "@/lib/hr/attendance-rules";

/**
 * The timesheet as a file (docs/HRM_PLAN.md §4.10, P30, D2): one row per time
 * entry, for the accountant or a country's payroll app. Per person, by day:
 * the clock in and out on the entry's branch's clock, the breaks, the hours
 * worked, the overtime, and what the day was. A day absent, on leave or a
 * holiday has a row without times; a week's overtime has a row on its last
 * day; each person ends with their totals. Hours are decimal (7.5), as
 * payroll apps read them.
 *
 * Pure: lib/hr/timesheets.ts reads the period, the route translates.
 */

export interface TimesheetFilePerson {
  employee: { code: string; name: string; homeLocationName: string | null };
  days: DayView[];
  weeks: WeekResult[];
  totals: AttendanceTotals;
  entries: TimeEntryView[];
}

export interface TimesheetFileContext {
  t: Translate;
  locale: string;
  direction: "ltr" | "rtl";
  businessName: string;
  from: string;
  to: string;
  branchName: string | null;
  generatedAt: string;
  overtimeOn: boolean;
}

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

// i18n-prefix: hr.attendance.status.
const STATUS_FALLBACK: Record<DayStatus, string> = {
  present: "Present",
  absent: "Absent",
  on_leave: "On leave",
  holiday: "Holiday",
  off: "Day off",
  not_in: "Not in yet",
  upcoming: "Coming up",
  not_employed: "Not employed",
};

/** The days that get a row without times. */
const MARKED_DAYS: ReadonlySet<DayStatus> = new Set(["absent", "on_leave", "holiday"]);

export function timesheetDocument(people: readonly TimesheetFilePerson[], ctx: TimesheetFileContext): ReportDocument {
  const { t } = ctx;
  const tag = `${ctx.locale}-u-nu-latn`;
  const longDay = new Intl.DateTimeFormat(tag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
  const time = (instant: string, timeZone: string, day: string) => {
    const date = new Date(instant);
    const clock = new Intl.DateTimeFormat(tag, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
    const onDay = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    return onDay === day ? clock : `${onDay} ${clock}`;
  };
  const status = (value: DayStatus) => t(`hr.attendance.status.${value}`, STATUS_FALLBACK[value]);

  const columns: ExportColumn[] = [
    { key: "employee", label: t("hr.timesheets.file.employee", "Employee") },
    { key: "code", label: t("hr.timesheets.file.code", "No.") },
    { key: "day", label: t("hr.timesheets.file.day", "Day"), kind: "day" },
    { key: "in", label: t("hr.timesheets.file.in", "In") },
    { key: "out", label: t("hr.timesheets.file.out", "Out") },
    { key: "breaks", label: t("hr.timesheets.file.breaks", "Breaks (min)"), kind: "number" },
    { key: "hours", label: t("hr.timesheets.file.hours", "Hours worked"), kind: "number" },
    ...(ctx.overtimeOn ? [{ key: "overtime", label: t("hr.timesheets.file.overtime", "Overtime hours"), kind: "number" as const }] : []),
    { key: "status", label: t("hr.timesheets.file.status", "Status") },
    { key: "branch", label: t("hr.timesheets.file.branch", "Branch") },
  ];

  const rows: ExportRow[] = [];
  for (const person of people) {
    const base = { employee: person.employee.name, code: person.employee.code };
    const entriesById = new Map(person.entries.map((entry) => [entry.id, entry]));
    for (const day of person.days) {
      const entries = day.entryIds.map((id) => entriesById.get(id)).filter((entry): entry is TimeEntryView => Boolean(entry));
      if (entries.length === 0 && MARKED_DAYS.has(day.status)) {
        const what = day.leave ? `${status(day.status)}: ${day.leave.typeName}` : day.holiday ? `${status(day.status)}: ${day.holiday.name}` : status(day.status);
        rows.push({ cells: { ...base, day: day.day, in: "", out: "", breaks: null, hours: 0, ...(ctx.overtimeOn ? { overtime: null } : {}), status: what, branch: "" } });
      }
      entries.forEach((entry, index) => {
        const flags: string[] = [status(day.status)];
        if (index === 0 && day.lateMinutes > 0) flags.push(t("hr.timesheets.flags.late", "{minutes} min late", { minutes: day.lateMinutes }));
        if (index === entries.length - 1 && day.earlyMinutes > 0) flags.push(t("hr.timesheets.flags.early", "left {minutes} min early", { minutes: day.earlyMinutes }));
        if (day.unscheduled && index === 0) flags.push(t("hr.timesheets.flags.unscheduled", "outside a shift"));
        if (entry.status === "missing_out") flags.push(t("hr.timesheets.flags.missingOut", "clock out missing"));
        if (entry.status === "open") flags.push(t("hr.timesheets.flags.open", "still clocked in"));
        if (entry.unconfirmed) flags.push(t("hr.timesheets.flags.unconfirmed", "offline, not confirmed"));
        if (entry.edited) flags.push(t("hr.timesheets.flags.edited", "changed by hand"));
        if (entry.inSource === "manual") flags.push(t("hr.timesheets.flags.manual", "typed by hand"));
        if (entry.approvedAt) flags.push(t("hr.timesheets.flags.approved", "approved"));
        rows.push({
          cells: {
            ...base,
            day: day.day,
            in: time(entry.clockInAt, entry.timeZone, day.day),
            out: entry.clockOutAt ? time(entry.clockOutAt, entry.timeZone, day.day) : "",
            breaks: entry.breakMinutes,
            hours: hours(entry.workedMinutes),
            ...(ctx.overtimeOn ? { overtime: index === 0 && day.dailyOvertimeMinutes > 0 ? hours(day.dailyOvertimeMinutes) : null } : {}),
            status: flags.join(" · "),
            branch: entry.locationName ?? "",
          },
        });
      });
      const week = ctx.overtimeOn ? person.weeks.find((entry) => entry.weekEnd === day.day && entry.weeklyOvertimeMinutes > 0) : undefined;
      if (week) {
        rows.push({
          cells: {
            ...base,
            day: day.day,
            in: "",
            out: "",
            breaks: null,
            hours: null,
            overtime: hours(week.weeklyOvertimeMinutes),
            status: t("hr.timesheets.file.weeklyOvertime", "Overtime of the week {from} – {to}", { from: longDay.format(asDate(week.weekStart)), to: longDay.format(asDate(week.weekEnd)) }),
            branch: "",
          },
        });
      }
    }
    rows.push({
      style: "subtotal",
      cells: {
        ...base,
        day: "",
        in: "",
        out: "",
        breaks: null,
        hours: hours(person.totals.workedMinutes),
        ...(ctx.overtimeOn ? { overtime: hours(person.totals.overtimeMinutes) } : {}),
        status: t("hr.timesheets.file.totals", "Total: {present} days present, {absent} absent, {leave} on leave", {
          present: person.totals.presentDays,
          absent: person.totals.absentDays,
          leave: person.totals.leaveDays,
        }),
        branch: "",
      },
    });
  }

  return {
    title: t("hr.timesheets.file.title", "Timesheet"),
    business: ctx.businessName,
    meta: [
      { label: t("hr.timesheets.file.period", "Period"), value: `${longDay.format(asDate(ctx.from))} – ${longDay.format(asDate(ctx.to))}` },
      ...(ctx.branchName ? [{ label: t("hr.timesheets.file.branch", "Branch"), value: ctx.branchName }] : []),
      { label: t("hr.timesheets.file.people", "People"), value: String(people.length) },
    ],
    currency: "",
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns,
        rows,
        note: t("hr.timesheets.file.note", "Times are on each branch's clock. An entry with its clock out missing counts no hours until it is fixed; pay counts only confirmed, approved hours."),
      },
    ],
    footer: t("hr.timesheets.file.generated", "Generated {at}", { at: ctx.generatedAt }),
    filename: safeFilename(`timesheet-${ctx.from}-${ctx.to}`),
  };
}
