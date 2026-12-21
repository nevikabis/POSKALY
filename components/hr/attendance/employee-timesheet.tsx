"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { CheckCheck } from "@/components/icons/i/check-check";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { DayView, TimeEntryView } from "@/lib/hr/attendance";
import type { AttendanceWarning } from "@/lib/hr/attendance-rules";
import type { AttendanceWaiverKind } from "@/lib/hr/hr-values";
import type { LabourWarning } from "@/lib/hr/labour-rules";
import type { ApproveResult, EmployeeTimesheet } from "@/lib/hr/timesheets";
import { cn } from "@/lib/utils";
import { ApprovalBadge, DayStatusBadge, useAttendanceText } from "./attendance-ui";
import { TimeEntryDialog, type TimeEntryTarget } from "./time-entry-dialog";
import { WaiverBadge, WaiverDialog, type WaiverTarget } from "./waiver-dialog";

/** The period presets: the pay periods first, then weeks. */
export function timesheetPresets(
  answer: Pick<EmployeeTimesheet, "today" | "weekStart" | "period" | "previousPeriod">,
  label: (key: string, fallback: string) => string,
): DayPreset[] {
  return [
    { id: "thisPeriod", label: label("hr.timesheets.presets.thisPeriod", "This pay period"), ...answer.period },
    { id: "lastPeriod", label: label("hr.timesheets.presets.lastPeriod", "Last pay period"), ...answer.previousPeriod },
    { id: "thisWeek", label: label("hr.timesheets.presets.thisWeek", "This week"), from: answer.weekStart, to: addDays(answer.weekStart, 6) },
    { id: "lastWeek", label: label("hr.timesheets.presets.lastWeek", "Last week"), from: addDays(answer.weekStart, -7), to: addDays(answer.weekStart, -1) },
    { id: "today", label: label("hr.timesheets.presets.today", "Today"), from: answer.today, to: answer.today },
  ];
}

/** A day worth a row: anything happened, or was due to. */
function shown(day: DayView): boolean {
  return day.entryIds.length > 0 || !["off", "upcoming", "not_employed"].includes(day.status);
}

/**
 * One person's period (§4.4): the totals, what needs a look, and day by day
 * their shifts and entries. With `hr.manage_attendance`: add an entry, change
 * one (with a reason), confirm offline ones, approve the period. Entries in an
 * approved pay run show a lock and cannot change (P16). Their file's Time tab
 * and a timesheet's row both open this.
 */
export function EmployeeTimesheetView({
  employeeId,
  permissions,
  initialRange,
  onChanged,
}: {
  employeeId: string;
  permissions: readonly string[];
  initialRange?: DayRange | null;
  onChanged?: () => void;
}): ReactNode {
  const text = useAttendanceText();
  const { tSafe } = text;
  const canManage = hasPermission(permissions, "hr.manage_attendance");
  const approveKey = useRequestKey("hr-timesheet-approve");
  const confirmKey = useRequestKey("hr-timesheet-confirm");
  const [answer, setAnswer] = useState<EmployeeTimesheet | null>(null);
  const [range, setRange] = useState<DayRange | null>(initialRange ?? null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "confirm" | null>(null);
  const [dialog, setDialog] = useState<TimeEntryTarget | null>(null);
  const [forgiving, setForgiving] = useState<WaiverTarget | null>(null);

  const load = useCallback(
    async (next: DayRange | null) => {
      setLoading(true);
      try {
        const result = await apiClient.get<EmployeeTimesheet>(`/api/hr/timesheets/employees/${employeeId}`, { query: next ? { from: next.from, to: next.to } : undefined });
        setAnswer(result);
        setRange({ from: result.from, to: result.to });
        setError(null);
      } catch (failure) {
        setError(describeApiError(failure, tSafe("hr.timesheets.loadFailed", "The timesheet could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [employeeId, tSafe],
  );

  useEffect(() => {
    void load(initialRange ?? null);
    // The first period only; a new one is chosen with the picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const reload = () => {
    void load(range);
    onChanged?.();
  };

  const downloadParams = useMemo(() => (range ? { employeeId, from: range.from, to: range.to } : ({} as Record<string, string>)), [employeeId, range]);
  const { busy: downloading, download } = useReportDownload("/api/hr/timesheets/export", downloadParams);
  const presets = useMemo(() => (answer ? timesheetPresets(answer, tSafe) : []), [answer, tSafe]);

  if (!answer || !range) {
    return error ? (
      <p className="text-muted-foreground rounded-md border p-6 text-sm">{error}</p>
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const zoneOf = (locationId: string) => answer.entries.find((entry) => entry.locationId === locationId)?.timeZone ?? answer.timeZone;
  const entriesById = new Map(answer.entries.map((entry) => [entry.id, entry]));
  const unconfirmedIds = answer.entries.filter((entry) => entry.unconfirmed && !entry.locked).map((entry) => entry.id);
  const lookAt = answer.warnings.filter((warning) => warning.kind !== "unapproved");
  const days = answer.days.filter(shown);
  // HRM2 (Q13): forgiven days, while the late rule is on; none on a day an approved pay run paid.
  const waivers = answer.waivers;
  const lockedDay = (day: string) => Boolean(waivers?.locked.some((run) => day >= run.from && day <= run.to));
  const forgivable = (day: DayView): AttendanceWaiverKind[] => {
    if (!waivers) return [];
    const done = new Set(waivers.items.filter((waiver) => waiver.day === day.day).map((waiver) => waiver.kind));
    const kinds: AttendanceWaiverKind[] = [];
    if (day.lateMinutes > 0) kinds.push("late");
    if (day.earlyMinutes > 0) kinds.push("early");
    if (day.status === "absent") kinds.push("absent");
    return kinds.filter((kind) => !done.has(kind));
  };

  const approve = async () => {
    setBusy("approve");
    try {
      const result = await apiClient.post<ApproveResult>(
        "/api/hr/timesheets/approve",
        { from: answer.from, to: answer.to, employeeIds: [employeeId] },
        { headers: { "Idempotency-Key": approveKey.current() } },
      );
      approveKey.settle();
      approveKey.reset();
      toast.success(tSafe("hr.timesheets.approved", "{count, plural, one {# entry approved} other {# entries approved}}", { count: result.approved }));
      for (const skipped of result.skipped) toast.warning(text.skipped(skipped));
      reload();
    } catch (failure) {
      approveKey.settle(failure);
      toast.error(describeApiError(failure, tSafe("hr.timesheets.approveFailed", "The hours were not approved")));
    } finally {
      setBusy(null);
    }
  };

  const confirmAll = async (ids: string[]) => {
    setBusy("confirm");
    try {
      const result = await apiClient.post<{ confirmed: number }>("/api/hr/timesheets/confirm", { entryIds: ids }, { headers: { "Idempotency-Key": confirmKey.current() } });
      confirmKey.settle();
      confirmKey.reset();
      toast.success(tSafe("hr.timesheets.confirmed", "{count, plural, one {# offline entry confirmed} other {# offline entries confirmed}}", { count: result.confirmed }));
      reload();
    } catch (failure) {
      confirmKey.settle(failure);
      toast.error(describeApiError(failure, tSafe("hr.timesheets.confirmFailed", "The entries were not confirmed")));
    } finally {
      setBusy(null);
    }
  };

  const entryLine = (entry: TimeEntryView, day: DayView) => (
    <div key={entry.id} className="flex flex-wrap items-center gap-1.5 py-0.5" data-testid="hr-time-entry">
      <span className="tabular-nums">
        {text.time(entry.clockInAt, entry.timeZone, day.day)} – {entry.clockOutAt ? text.time(entry.clockOutAt, entry.timeZone, day.day) : "…"}
      </span>
      {entry.status === "missing_out" ? <Badge variant="destructive">{tSafe("hr.timesheets.flags.missingOut", "clock out missing")}</Badge> : null}
      {entry.status === "open" ? <Badge variant="secondary">{tSafe("hr.timesheets.flags.open", "still clocked in")}</Badge> : null}
      {entry.unconfirmed ? (
        <Badge variant="outline" className="border-status-warning text-status-warning-ink">
          {tSafe("hr.timesheets.flags.unconfirmed", "offline, not confirmed")}
        </Badge>
      ) : null}
      {entry.inSource === "manual" ? <Badge variant="outline">{tSafe("hr.timesheets.flags.manual", "typed by hand")}</Badge> : null}
      {entry.edited ? (
        <Badge variant="outline" title={entry.note ?? undefined}>
          {tSafe("hr.timesheets.flags.edited", "changed by hand")}
        </Badge>
      ) : null}
      {entry.approvedAt ? <ShieldCheck className="h-3.5 w-3.5 text-status-success-ink" aria-label={tSafe("hr.timesheets.flags.approved", "approved")} /> : null}
      {entry.locked ? <Lock className="text-muted-foreground h-3.5 w-3.5" aria-label={tSafe("hr.timesheets.locked", "In an approved pay run")} /> : null}
      {answer.branches.length > 1 && entry.locationName ? <span className="text-muted-foreground text-xs">{entry.locationName}</span> : null}
      {canManage && !entry.locked ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          aria-label={tSafe("hr.timesheets.entry.editTitle", "Change time entry")}
          onClick={() => setDialog({ mode: "edit", employeeName: answer.employee.name, entry })}
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
      ) : null}
      {canManage && entry.unconfirmed && !entry.locked ? (
        <Button type="button" variant="ghost" size="sm" className="h-6 px-2" disabled={busy !== null} onClick={() => void confirmAll([entry.id])}>
          {tSafe("hr.timesheets.confirm", "Confirm")}
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-4" data-testid="hr-employee-timesheet">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, range)?.id}
            value={range}
            today={answer.today}
            onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
            onApplyRange={(next) => void load(next)}
            triggerClassName={PERIOD_FIELD_TRIGGER}
            showDays
          />
        </div>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
        <ApprovalBadge state={answer.approval} />
        <div className="ms-auto flex flex-wrap gap-2">
          {canManage && unconfirmedIds.length > 0 ? (
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void confirmAll(unconfirmedIds)}>
              {busy === "confirm" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.timesheets.confirmAll", "Confirm offline ({count})", { count: unconfirmedIds.length })}
            </Button>
          ) : null}
          {canManage && answer.employee.status === "active" && answer.branches.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setDialog({
                  mode: "new",
                  employeeId,
                  employeeName: answer.employee.name,
                  day: answer.today <= answer.to ? answer.today : answer.to,
                  locationId: answer.branches.some((branch) => branch._id === answer.employee.homeLocationId) ? answer.employee.homeLocationId : answer.branches[0]!._id,
                })
              }
              data-testid="hr-time-entry-add"
            >
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.timesheets.entry.newTitle", "Add time entry")}
            </Button>
          ) : null}
          {canManage && answer.totals.unapproved > 0 ? (
            <Button type="button" disabled={busy !== null} onClick={() => void approve()} data-testid="hr-timesheet-approve">
              {busy === "approve" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCheck className="me-1.5 h-4 w-4" />}
              {tSafe("hr.timesheets.approvePeriod", "Approve the period")}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" disabled={downloading !== null}>
                {downloading ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Download className="me-1.5 h-4 w-4" />}
                {tSafe("hr.timesheets.download", "Download")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void download("csv")}>
                <FileText className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadCsv", "CSV")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void download("pdf")}>
                <FileText className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadPdf", "PDF")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("hr.timesheets.columns.hours", "Hours")} value={text.hours(answer.totals.workedMinutes)} />
        {answer.overtimeOn ? (
          <StatStripCell
            label={tSafe("hr.timesheets.columns.overtime", "Overtime")}
            value={answer.employee.overtimeEligible ? text.hours(answer.totals.overtimeMinutes) : "—"}
            hint={answer.employee.overtimeEligible ? undefined : tSafe("hr.timesheets.noOvertime", "Not paid overtime")}
          />
        ) : null}
        <StatStripCell label={tSafe("hr.timesheets.columns.present", "Present")} value={String(answer.totals.presentDays)} />
        <StatStripCell label={tSafe("hr.timesheets.columns.absent", "Absent")} value={String(answer.totals.absentDays)} tone={answer.totals.absentDays > 0 ? "rose" : undefined} />
        <StatStripCell label={tSafe("hr.timesheets.columns.late", "Late")} value={String(answer.totals.lateDays)} />
        <StatStripCell label={tSafe("hr.timesheets.columns.leave", "On leave")} value={String(answer.totals.leaveDays)} tone={answer.totals.leaveDays > 0 ? "sky" : undefined} />
      </StatStrip>

      <WarningList warnings={lookAt} timeZone={answer.timeZone} />

      {days.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.timesheets.emptyDays", "Nothing in this period.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.timesheets.columns.day", "Day")}</TableHead>
              <TableHead>{tSafe("hr.timesheets.columns.status", "Status")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.timesheets.columns.shift", "Shift")}</TableHead>
              <TableHead>{tSafe("hr.timesheets.columns.entries", "In – out")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">{tSafe("hr.timesheets.columns.breaks", "Breaks")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.timesheets.columns.hours", "Hours")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {days.map((day) => {
              const entries = day.entryIds.map((id) => entriesById.get(id)).filter((entry): entry is TimeEntryView => Boolean(entry));
              const breakMinutes = entries.reduce((sum, entry) => sum + entry.breakMinutes, 0);
              return (
                <TableRow key={day.day} className={cn(day.status === "absent" && "bg-status-danger-soft/50")}>
                  <TableCell className="whitespace-nowrap align-top">{text.day(day.day)}</TableCell>
                  <TableCell className="align-top">
                    <div className="flex flex-col items-start gap-1">
                      <DayStatusBadge status={day.status} />
                      {day.leave ? <span className="text-muted-foreground text-xs">{day.leave.typeName}</span> : null}
                      {day.holiday ? <span className="text-muted-foreground text-xs">{day.holiday.name}</span> : null}
                      {day.lateMinutes > 0 ? <span className="text-xs text-status-warning-ink">{tSafe("hr.timesheets.flags.late", "{minutes} min late", { minutes: day.lateMinutes })}</span> : null}
                      {day.earlyMinutes > 0 ? (
                        <span className="text-xs text-status-warning-ink">{tSafe("hr.timesheets.flags.early", "left {minutes} min early", { minutes: day.earlyMinutes })}</span>
                      ) : null}
                      {day.unscheduled ? <span className="text-muted-foreground text-xs">{tSafe("hr.timesheets.flags.unscheduled", "outside a shift")}</span> : null}
                      {waivers?.items
                        .filter((waiver) => waiver.day === day.day)
                        .map((waiver) => <WaiverBadge key={waiver.id} waiver={waiver} canUndo={canManage && !lockedDay(day.day)} onChanged={reload} />)}
                      {canManage && !lockedDay(day.day) && forgivable(day).length > 0 ? (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto px-0 py-0 text-xs"
                          data-testid="hr-waiver-open"
                          onClick={() => setForgiving({ employeeId, employeeName: answer.employee.name, day: day.day, dayText: text.day(day.day), kinds: forgivable(day) })}
                        >
                          {tSafe("hr.waivers.open", "Forgive")}
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="hidden align-top tabular-nums md:table-cell">
                    {day.shifts.map((shift) => (
                      <div key={shift.id}>
                        {text.time(shift.startsAt, answer.timeZone)} – {text.time(shift.endsAt, answer.timeZone)}
                      </div>
                    ))}
                  </TableCell>
                  <TableCell className="align-top">{entries.map((entry) => entryLine(entry, day))}</TableCell>
                  <TableCell className="hidden text-right align-top tabular-nums sm:table-cell">{entries.length ? tSafe("hr.timesheets.minutes", "{count} min", { count: breakMinutes }) : ""}</TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    {entries.length ? text.hours(day.workedMinutes) : ""}
                    {day.dailyOvertimeMinutes > 0 ? (
                      <div className="text-muted-foreground text-xs">{tSafe("hr.timesheets.overtimeShort", "+{hours} OT", { hours: text.hours(day.dailyOvertimeMinutes) })}</div>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      )}

      {answer.weeks.some((week) => week.weeklyOvertimeMinutes > 0) ? (
        <p className="text-muted-foreground text-sm">
          {answer.weeks
            .filter((week) => week.weeklyOvertimeMinutes > 0)
            .map((week) =>
              tSafe("hr.timesheets.weeklyOvertime", "Week {from} – {to}: {hours} h of weekly overtime", {
                from: text.day(week.weekStart),
                to: text.day(week.weekEnd),
                hours: text.hours(week.weeklyOvertimeMinutes),
              }),
            )
            .join(" · ")}
        </p>
      ) : null}

      <WaiverDialog target={forgiving} onOpenChange={(open) => !open && setForgiving(null)} onSaved={reload} />
      <TimeEntryDialog target={dialog} branches={answer.branches} timeZoneOf={zoneOf} onOpenChange={(open) => !open && setDialog(null)} onSaved={reload} />
    </div>
  );
}

/** What needs a look, in amber; the first few, then a count. */
export function WarningList({ warnings, timeZone }: { warnings: ReadonlyArray<AttendanceWarning | LabourWarning>; timeZone: string }) {
  const text = useAttendanceText();
  const [all, setAll] = useState(false);
  if (warnings.length === 0) return null;
  const visible = all ? warnings : warnings.slice(0, 6);
  return (
    <div className="rounded-md border border-status-warning-line bg-status-warning-soft p-3" data-testid="hr-attendance-warnings">
      <p className="flex items-center gap-1.5 text-sm font-medium text-status-warning-ink">
        <AlertTriangle className="h-4 w-4" />
        {text.tSafe("hr.timesheets.lookAt", "Worth a look")}
      </p>
      <ul className="mt-2 list-disc space-y-1 ps-5 text-sm text-status-warning-ink">
        {visible.map((warning, index) => (
          <li key={`${warning.kind}-${index}`}>{text.warning(warning, timeZone)}</li>
        ))}
      </ul>
      {warnings.length > visible.length ? (
        <Button type="button" variant="link" size="sm" className="h-auto px-0 text-status-warning-ink" onClick={() => setAll(true)}>
          {text.tSafe("hr.timesheets.showAll", "Show all {count}", { count: warnings.length })}
        </Button>
      ) : null}
    </div>
  );
}
