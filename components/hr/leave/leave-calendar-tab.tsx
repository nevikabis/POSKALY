"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import { addMonths } from "@/lib/dates/business-time";
import type { LeaveCalendar } from "@/lib/hr/leave-requests";
import { cn } from "@/lib/utils";
import { ColourDot, LEAVE_COLOURS, useLeaveText, type LeaveSetup } from "./leave-ui";

/** The month a day is in, "YYYY-MM", on the viewer's clock. */
function thisMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * HR → Leave → Calendar (§4.6): the month as a grid, one row per person away
 * in it, one column per day, at one branch or all. Approved leave is drawn in
 * its type's colour, pending leave faded, and holidays are marked over the days.
 */
export function LeaveCalendarTab({ setup }: { setup: LeaveSetup }) {
  const text = useLeaveText();
  const { tSafe, locale } = text;
  const [month, setMonth] = useState(thisMonth);
  const [location, setLocation] = useState("all");
  const [data, setData] = useState<LeaveCalendar | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    apiClient
      .get<LeaveCalendar>("/api/hr/leave/calendar", { query: { month, location: location === "all" ? undefined : location } })
      .then((loaded) => live && setData(loaded))
      .catch((error: unknown) => toast.error(text.error(error)));
    return () => {
      live = false;
    };
  }, [location, month, text]);

  const monthName = useMemo(
    () => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`)),
    [locale, month],
  );
  const weekday = useMemo(() => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "narrow", timeZone: "UTC" }), [locale]);
  const holidays = useMemo(() => {
    const byDay = new Map<string, string[]>();
    for (const holiday of data?.holidays ?? []) byDay.set(holiday.day, [...(byDay.get(holiday.day) ?? []), holiday.name]);
    return byDay;
  }, [data]);

  return (
    <div className="space-y-3" data-testid="leave-calendar">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="icon" aria-label={tSafe("hr.leave.calendar.previous", "Previous month")} onClick={() => setMonth((value) => addMonths(value, -1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-36 text-center font-medium">{monthName}</span>
          <Button type="button" variant="outline" size="icon" aria-label={tSafe("hr.leave.calendar.next", "Next month")} onClick={() => setMonth((value) => addMonths(value, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setMonth(thisMonth())}>
            {tSafe("hr.leave.calendar.today", "This month")}
          </Button>
        </div>
        {setup.branches.length > 1 ? (
          <Select value={location} onValueChange={setLocation}>
            <SelectTrigger className="w-48" aria-label={tSafe("hr.leave.list.branch", "Branch")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tSafe("hr.leave.list.allBranches", "All branches")}</SelectItem>
              {setup.branches.map((branch) => (
                <SelectItem key={branch.id} value={branch.id}>
                  {branch.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      {!data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 min-w-36 bg-background">{tSafe("hr.leave.request.employee", "Employee")}</TableHead>
              {data.days.map((day) => {
                const names = holidays.get(day);
                return (
                  <TableHead
                    key={day}
                    title={names?.join(", ")}
                    className={cn("w-8 min-w-8 px-0 text-center text-[11px] leading-tight", names && "bg-status-warning-soft text-status-warning-ink")}
                  >
                    <div>{weekday.format(new Date(`${day}T00:00:00Z`))}</div>
                    <div className="tabular-nums">{Number(day.slice(8))}</div>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.people.length === 0 ? (
              <TableRow>
                <TableCell colSpan={data.days.length + 1} className="py-6 text-center text-muted-foreground">
                  {tSafe("hr.leave.calendar.nobody", "Nobody is on leave this month.")}
                </TableCell>
              </TableRow>
            ) : (
              data.people.map((person) => (
                <TableRow key={person.employeeId}>
                  <TableCell className="sticky left-0 z-10 bg-background">
                    <div className="font-medium">{person.employeeName}</div>
                    <div className="text-xs text-muted-foreground">{person.employeeCode}</div>
                  </TableCell>
                  {data.days.map((day) => {
                    const leave = person.requests.find((request) => request.fromDay <= day && request.toDay >= day);
                    return (
                      <TableCell key={day} className="px-0.5 py-1">
                        {leave ? (
                          <div
                            title={`${leave.leaveTypeName} · ${text.status(leave.status)}`}
                            className={cn("h-5 rounded-sm", LEAVE_COLOURS[leave.colour].bar, leave.status === "pending" && "opacity-40")}
                          />
                        ) : null}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))
            )}
          </TableBody>
        </TableFrame>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {setup.types
          .filter((type) => type.isActive)
          .map((type) => (
            <span key={type.id} className="inline-flex items-center gap-1.5">
              <ColourDot colour={type.colour} />
              {type.name}
            </span>
          ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-slate-400 opacity-40" />
          {text.status("pending")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-status-warning-soft" />
          {tSafe("hr.leave.calendar.holiday", "Holiday")}
        </span>
      </div>
    </div>
  );
}
