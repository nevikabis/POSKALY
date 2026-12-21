"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Coffee } from "@/components/icons/i/coffee";
import { Loader2 } from "@/components/icons/i/loader-2";
import { LogIn } from "@/components/icons/i/log-in";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import Link from "@/components/language/link";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AttendanceToday, TodayRow } from "@/lib/hr/attendance";
import { cn } from "@/lib/utils";
import { DayStatusBadge, useAttendanceText } from "./attendance-ui";

/** The board looks again on its own this often. */
const REFRESH_MS = 60_000;

type Answer = Omit<AttendanceToday, "locationId" | "timeZone" | "day"> & { locationId: string | null; timeZone: string | null; day: string | null };

/** In first, then on a break, then the rest; by name within each. */
function order(row: TodayRow): number {
  if (row.state === "in") return 0;
  if (row.state === "break") return 1;
  if (row.status === "not_in" || row.status === "absent") return 2;
  if (row.status === "present") return 3;
  return 4;
}

/**
 * HR → Attendance → Today (§4.4): a branch's people now, on its clock: who is
 * in and since when, who is on a break, who has not come in yet for a shift
 * that started, who is late, absent, on leave or off. It looks again every
 * minute. A name opens their file's Time tab.
 */
export function AttendanceTodayTab(props: HrContentProps): ReactNode {
  void props;
  const text = useAttendanceText();
  const { tSafe } = text;
  const [branch, setBranch] = useState<string | undefined>(undefined);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiClient.get<Answer>("/api/hr/attendance/today", { query: { locationId: branch } });
      setAnswer(result);
      setError(null);
    } catch (failure) {
      setError(describeApiError(failure, tSafe("hr.attendance.today.loadFailed", "Today's attendance could not be loaded")));
    } finally {
      setLoading(false);
    }
  }, [branch, tSafe]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const rows = useMemo(() => [...(answer?.rows ?? [])].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)), [answer?.rows]);

  if (!answer) {
    return error ? (
      <p className="text-muted-foreground rounded-md border p-6 text-sm">{error}</p>
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }
  if (!answer.locationId || !answer.timeZone || !answer.day) {
    return <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.attendance.today.noBranch", "You do not work at any branch.")}</p>;
  }
  const zone = answer.timeZone;
  const count = (pick: (row: TodayRow) => boolean) => answer.rows.filter(pick).length;
  const now = new Date(answer.now);

  const stateCell = (row: TodayRow) => {
    if (row.state === "in")
      return (
        <span className="flex items-center gap-1.5 text-status-success-ink">
          <LogIn className="h-4 w-4" />
          {tSafe("hr.attendance.today.inSince", "In since {time}", { time: text.time(row.since, zone) })}
        </span>
      );
    if (row.state === "break")
      return (
        <span className="flex items-center gap-1.5 text-status-warning-ink">
          <Coffee className="h-4 w-4" />
          {tSafe("hr.attendance.today.breakSince", "On a break since {time}", { time: text.time(row.since, zone) })}
        </span>
      );
    if (row.lastOut) return <span className="text-muted-foreground">{tSafe("hr.attendance.today.outAt", "Left at {time}", { time: text.time(row.lastOut, zone) })}</span>;
    return <span className="text-muted-foreground">{tSafe("hr.attendance.today.out", "Not in")}</span>;
  };

  const shiftStarted = (row: TodayRow) => row.shifts.some((shift) => new Date(shift.startsAt).getTime() <= now.getTime());

  return (
    <div className="space-y-4" data-testid="hr-attendance-today">
      <div className="flex flex-wrap items-center gap-2">
        {answer.branches.length > 1 ? (
          <div className="w-full sm:w-56">
            <NativeSelect aria-label={tSafe("hr.timesheets.branch", "Branch")} value={answer.locationId} onChange={(event) => setBranch(event.target.value)}>
              {answer.branches.map((entry) => (
                <option key={entry._id} value={entry._id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <span className="text-muted-foreground text-sm">
          {tSafe("hr.attendance.today.asOf", "{day}, as of {time}", { day: text.longDay(answer.day), time: text.time(answer.now, zone) })}
        </span>
        <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.attendance.today.refresh", "Refresh")} onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("hr.attendance.today.stats.in", "In")} value={String(count((row) => row.state === "in"))} />
        <StatStripCell label={tSafe("hr.attendance.today.stats.onBreak", "On a break")} value={String(count((row) => row.state === "break"))} />
        <StatStripCell label={tSafe("hr.attendance.today.stats.notIn", "Not in yet")} value={String(count((row) => row.status === "not_in" && shiftStarted(row)))} />
        <StatStripCell label={tSafe("hr.attendance.today.stats.late", "Late")} value={String(count((row) => row.lateMinutes > 0))} />
        <StatStripCell label={tSafe("hr.attendance.today.stats.absent", "Absent")} value={String(count((row) => row.status === "absent"))} tone={count((row) => row.status === "absent") > 0 ? "rose" : undefined} />
        <StatStripCell label={tSafe("hr.attendance.today.stats.onLeave", "On leave")} value={String(count((row) => row.status === "on_leave"))} tone="sky" />
      </StatStrip>

      {rows.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.attendance.today.empty", "Nobody works at this branch today.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.timesheets.columns.employee", "Employee")}</TableHead>
              <TableHead>{tSafe("hr.attendance.today.now", "Now")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.timesheets.columns.shift", "Shift")}</TableHead>
              <TableHead className="hidden sm:table-cell">{tSafe("hr.attendance.today.firstIn", "First in")}</TableHead>
              <TableHead>{tSafe("hr.timesheets.columns.status", "Status")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.attendance.today.worked", "Worked")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.employeeId} className={cn(row.status === "absent" && "bg-status-danger-soft/50")} data-testid="hr-today-row">
                <TableCell>
                  <Link href={`/hr/employees/${row.employeeId}?tab=time`} className="font-medium hover:underline">
                    {row.name}
                  </Link>
                  <div className="text-muted-foreground text-xs">
                    {row.code}
                    {row.jobTitle ? ` · ${row.jobTitle}` : ""}
                  </div>
                </TableCell>
                <TableCell>
                  {stateCell(row)}
                  {row.clockedInAt ? <div className="text-muted-foreground text-xs">{tSafe("hr.attendance.today.atBranch", "at {branch}", { branch: row.clockedInAt })}</div> : null}
                </TableCell>
                <TableCell className="hidden tabular-nums md:table-cell">
                  {row.shifts.map((shift, index) => (
                    <div key={index}>
                      {text.time(shift.startsAt, zone)} – {text.time(shift.endsAt, zone)}
                      {shift.locationId !== answer.locationId && shift.locationName ? <span className="text-muted-foreground text-xs"> · {shift.locationName}</span> : null}
                    </div>
                  ))}
                </TableCell>
                <TableCell className="hidden tabular-nums sm:table-cell">{text.time(row.firstIn, zone)}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1">
                    <DayStatusBadge status={row.status} />
                    {row.lateMinutes > 0 ? (
                      <Badge variant="outline" className="border-status-warning text-status-warning-ink">
                        {tSafe("hr.timesheets.flags.late", "{minutes} min late", { minutes: row.lateMinutes })}
                      </Badge>
                    ) : null}
                    {row.missingOut > 0 ? <Badge variant="destructive">{tSafe("hr.timesheets.flags.missingOut", "clock out missing")}</Badge> : null}
                    {row.unconfirmed > 0 ? <Badge variant="outline">{tSafe("hr.timesheets.flags.unconfirmed", "offline, not confirmed")}</Badge> : null}
                  </div>
                  {row.leave ? <div className="text-muted-foreground text-xs">{row.leave.typeName}</div> : null}
                  {row.holiday ? <div className="text-muted-foreground text-xs">{row.holiday}</div> : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.workedMinutes > 0 ? text.duration(row.workedMinutes) : ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}
