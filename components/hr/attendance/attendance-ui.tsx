"use client";

import { useCallback, useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useLabourWarningText } from "@/components/hr/labour-warning-text";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { businessDay, businessMinuteOfDay, DAY_PATTERN } from "@/lib/dates/business-time";
import type { AttendanceWarning, DayStatus, EntryProblem } from "@/lib/hr/attendance-rules";
import type { LabourWarning } from "@/lib/hr/labour-rules";
import type { ApprovalState } from "@/lib/hr/timesheets";
import { instantAtMinute } from "@/lib/hr/hr-time";
import { cn } from "@/lib/utils";

/**
 * What the attendance screens share (docs/HRM_PLAN.md §4.4): the words for a
 * day's status, a warning, a problem with typed times and an approval; times
 * on a branch's clock; hours as "7.5". Warnings and problems come from the
 * server as `{ kind, params }` and are worded here, so a kind added later
 * needs only its words.
 */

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

const STATUS_TONE: Record<DayStatus, string> = {
  present: "bg-status-success-soft text-status-success-ink",
  absent: "bg-status-danger-soft text-status-danger-ink",
  on_leave: "bg-status-info-soft text-status-info-ink",
  holiday: "bg-status-violet-soft text-status-violet-ink",
  off: "bg-muted text-muted-foreground",
  not_in: "bg-status-warning-soft text-status-warning-ink",
  upcoming: "bg-muted text-muted-foreground",
  not_employed: "bg-muted text-muted-foreground",
};

// i18n-prefix: hr.attendance.warnings.
const WARNING_FALLBACK: Record<string, string> = {
  missing_clock_out: "{day}: clock out missing (in at {clockInAt}); it counts no hours until it is fixed",
  unconfirmed: "{day}: taken offline at {clockInAt}, not confirmed yet",
  unapproved: "{count, plural, one {# entry} other {# entries}} not approved yet",
  absent: "{day}: absent",
  late: "{day}: {minutes} min late",
  early: "{day}: left {minutes} min early",
  unscheduled: "{day}: worked outside a shift",
  missed_shift: "{day}: the shift {startsAt} – {endsAt} has no clock in",
  leave_conflict: "{day}: a shift on a day of leave ({leaveType})",
  worked_on_leave: "{day}: worked on a day of leave ({leaveType})",
  still_open: "{count, plural, one {# entry is} other {# entries are}} still clocked in",
};

// i18n-prefix: hr.attendance.skipped.
const SKIPPED_FALLBACK: Record<string, string> = {
  missing_clock_out: "{count, plural, one {# entry has} other {# entries have}} the clock out missing",
  unconfirmed: "{count, plural, one {# entry was} other {# entries were}} taken offline and not confirmed",
  still_open: "{count, plural, one {# entry is} other {# entries are}} still clocked in",
};

// i18n-prefix: hr.timesheets.problems.
const PROBLEM_FALLBACK: Record<string, string> = {
  out_before_in: "The clock out must come after the clock in.",
  too_long: "An entry can be at most {hours} hours long.",
  in_future: "The times cannot be in the future.",
  break_outside: "Break {position} is outside the entry's times.",
  break_open: "Break {position} needs an end.",
  break_overlap: "Break {position} overlaps the next one.",
  overlap: "This overlaps another of their entries ({clockInAt} – {clockOutAt}).",
  not_employed: "They are not employed on {day}.",
  not_their_branch: "They do not work at that branch.",
};

// i18n-prefix: hr.timesheets.approval.
const APPROVAL_FALLBACK: Record<ApprovalState, string> = {
  none: "No hours",
  pending: "To approve",
  partial: "Partly approved",
  approved: "Approved",
};

/** An instant's day and "HH:mm" on a clock; and back. */
export function localParts(instant: string, timeZone: string): { day: string; time: string } {
  const date = new Date(instant);
  const minute = businessMinuteOfDay(date, timeZone);
  return { day: businessDay(date, timeZone), time: `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}` };
}

export function instantOf(day: string, time: string, timeZone: string): string | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match || !DAY_PATTERN.test(day)) return null;
  return instantAtMinute(day, Number(match[1]) * 60 + Number(match[2]), timeZone).toISOString();
}

/** The words and formats of the attendance screens, in the reader's language. */
export function useAttendanceText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const labourText = useLabourWarningText();
  const locale = useLocale();
  const tag = `${locale}-u-nu-latn`;
  const dayFormat = useMemo(() => new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }), [tag]);
  const longFormat = useMemo(() => new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }), [tag]);
  const hoursFormat = useMemo(() => new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }), [tag]);

  const day = useCallback((value: string) => dayFormat.format(new Date(`${value}T00:00:00Z`)), [dayFormat]);
  const longDay = useCallback((value: string) => longFormat.format(new Date(`${value}T00:00:00Z`)), [longFormat]);
  /** "09:04" on the clock given; "Tue 06:01" when it is another day than `onDay`. */
  const time = useCallback(
    (instant: string | null | undefined, timeZone: string, onDay?: string) => {
      if (!instant) return "";
      const parts = localParts(instant, timeZone);
      return onDay && parts.day !== onDay ? `${day(parts.day)} ${parts.time}` : parts.time;
    },
    [day],
  );
  const hours = useCallback((minutes: number) => hoursFormat.format(Math.round((minutes / 60) * 100) / 100), [hoursFormat]);
  /** "7 h 18 min". */
  const duration = useCallback(
    (minutes: number) => tSafe("hr.attendance.duration", "{hours} h {minutes} min", { hours: Math.floor(minutes / 60), minutes: minutes % 60 }),
    [tSafe],
  );

  return useMemo(() => {
    const params = (raw: Record<string, string | number>, timeZone: string) =>
      Object.fromEntries(
        Object.entries(raw).map(([name, value]) => {
          if (typeof value !== "string") return [name, value];
          if (DAY_PATTERN.test(value)) return [name, longDay(value)];
          if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return [name, time(value, timeZone)];
          return [name, value];
        }),
      );
    return {
      tSafe,
      locale,
      day,
      longDay,
      time,
      hours,
      duration,
      status: (status: DayStatus) => tSafe(`hr.attendance.status.${status}`, STATUS_FALLBACK[status]),
      /** An attendance warning, or a labour-law reminder (P35) in its own words. */
      warning: (warning: AttendanceWarning | LabourWarning, timeZone: string) =>
        labourText(warning) ??
        tSafe(`hr.attendance.warnings.${warning.kind}`, WARNING_FALLBACK[warning.kind] ?? warning.kind, params(warning.params, timeZone)),
      skipped: (warning: AttendanceWarning) => tSafe(`hr.attendance.skipped.${warning.kind}`, SKIPPED_FALLBACK[warning.kind] ?? warning.kind, warning.params),
      problem: (problem: EntryProblem, timeZone: string) =>
        tSafe(`hr.timesheets.problems.${problem.kind}`, PROBLEM_FALLBACK[problem.kind] ?? problem.kind, params(problem.params, timeZone)),
      approval: (state: ApprovalState) => tSafe(`hr.timesheets.approval.${state}`, APPROVAL_FALLBACK[state]),
    };
  }, [day, duration, hours, labourText, locale, longDay, time, tSafe]);
}

export function DayStatusBadge({ status, className }: { status: DayStatus; className?: string }) {
  const text = useAttendanceText();
  return (
    <Badge variant="outline" className={cn("border-transparent font-normal", STATUS_TONE[status], className)}>
      {text.status(status)}
    </Badge>
  );
}

export function ApprovalBadge({ state }: { state: ApprovalState }) {
  const text = useAttendanceText();
  return <Badge variant={state === "approved" ? "secondary" : state === "none" ? "outline" : "default"}>{text.approval(state)}</Badge>;
}

/** The problems of a refused entry, from the error's details (`TIME_ENTRY_INVALID`). */
export function problemsOf(details: unknown): EntryProblem[] | null {
  const problems = (details as { problems?: unknown } | undefined)?.problems;
  return Array.isArray(problems) ? (problems as EntryProblem[]) : null;
}
