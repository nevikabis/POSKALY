"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getCalendar, listBranches, type Appointment, type AppointmentStatus } from "@/components/appointments/appointments-client";
import { addDays, clockOf, fromLocal, useSay } from "@/components/appointments/format";
import { ROW, WidgetEmpty, WidgetFrame, WidgetList } from "@/components/dashboard/widget-frame";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Badge } from "@/components/ui/badge";

/**
 * "Today's appointments" on the dashboard of a business that books (lib/dashboard/widgets.ts `todayAppointments`,
 * first on the Overview; a clinic has its own day strip instead): the day's appointments counted by status, and the next five
 * still to come with their time, customer, service and staff, each the calendar's. Read with the calendar's own read (the
 * branch the dashboard is narrowed to, else every branch the viewer works at), so it shows only what the viewer may open.
 */

/** The day's appointments of the branches given (every branch the person works at when none are), by their time. */
async function readDay(day: string, zone: string, branchIds?: readonly string[]): Promise<Appointment[]> {
  const ids = branchIds ?? (await listBranches()).map((branch) => branch.id);
  const read = await Promise.all(ids.map((locationId) => getCalendar({ locationId, from: fromLocal(`${day}T00:00`, zone), to: fromLocal(`${addDays(day, 1)}T00:00`, zone) })));
  return read.flatMap((branch) => branch.appointments).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** Reads again when the person comes back to the tab, in the place of a "Refresh" button. */
function useReloadOnFocus(load: () => unknown): void {
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  }, [load]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void latest.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
}

/** The statuses counted, in the day's order; a status with none is left out. */
const COUNTED: readonly AppointmentStatus[] = ["requested", "confirmed", "checked_in", "in_progress", "completed", "no_show", "cancelled"];
/** Still to come or in the chair: the "next" list. */
const AHEAD: ReadonlySet<AppointmentStatus> = new Set(["requested", "confirmed", "checked_in", "in_progress"]);
const SHOWN = 5;

const STATUS_WORDS: Record<AppointmentStatus, string> = {
  requested: "Requested",
  confirmed: "Booked",
  checked_in: "Arrived",
  in_progress: "In service",
  completed: "Done",
  no_show: "No-show",
  cancelled: "Cancelled",
};

const TONE: Partial<Record<AppointmentStatus, "warning" | "success" | "danger" | "neutral">> = {
  requested: "warning",
  checked_in: "warning",
  in_progress: "success",
  completed: "success",
  no_show: "danger",
};

/** The appointments still to come, who is here first, then by their time; at most five. Pure. */
export function nextAppointments(appointments: readonly Appointment[], shown = SHOWN): Appointment[] {
  const here = (row: Appointment) => Number(row.status === "checked_in" || row.status === "in_progress");
  return appointments
    .filter((row) => AHEAD.has(row.status))
    .sort((a, b) => here(b) - here(a) || a.startsAt.localeCompare(b.startsAt))
    .slice(0, shown);
}

/** The day's count by status, statuses with none left out, in the day's order. Pure. */
export function appointmentCounts(appointments: readonly Appointment[]): Array<{ status: AppointmentStatus; count: number }> {
  return COUNTED.map((status) => ({ status, count: appointments.filter((row) => row.status === status).length })).filter((entry) => entry.count > 0);
}

export function TodayAppointmentsWidget({ locationId, today, zone, locale }: { locationId: string | null; today: string; zone: string; locale: string }) {
  const say = useSay();
  const [rows, setRows] = useState<Appointment[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows(await readDay(today, zone, locationId ? [locationId] : undefined));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [locationId, today, zone]);
  useEffect(() => void load(), [load]);
  useReloadOnFocus(load);

  const counts = rows ? appointmentCounts(rows) : [];
  const next = rows ? nextAppointments(rows) : [];
  const status = (value: AppointmentStatus) => say(`dashToday.status.${value}`, STATUS_WORDS[value]);
  const staffOf = (row: Appointment) => [...new Set(row.items.map((item) => item.employeeName).filter((name): name is string => !!name))].join(", ");

  return (
    <WidgetFrame
      testId="dashboard-today-appointments"
      icon={<CalendarClock />}
      title={say("dashToday.title", "Today's appointments")}
      subtitle={rows ? say("dashToday.total", "{count} today", { count: new Intl.NumberFormat(`${locale}-u-nu-latn`).format(rows.length) }) : undefined}
      link={{ href: "/appointments", label: say("dashToday.calendar", "Open the calendar") }}
    >
      {failed ? (
        <WidgetEmpty testId="dashboard-today-appointments-failed">{say("dashToday.failed", "Could not load today's appointments")}</WidgetEmpty>
      ) : rows === null ? (
        <div className="h-24 animate-pulse rounded-control bg-muted" aria-busy />
      ) : rows.length === 0 ? (
        <WidgetEmpty testId="dashboard-today-appointments-none">{say("dashToday.none", "No appointments today")}</WidgetEmpty>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2" data-testid="dashboard-today-appointments-counts">
            {counts.map((entry) => (
              <Badge key={entry.status} variant={TONE[entry.status] ?? "neutral"} data-status={entry.status}>
                {status(entry.status)} · {entry.count}
              </Badge>
            ))}
          </div>
          {next.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-caption font-semibold text-ink-3">{say("dashToday.next", "Next up")}</h3>
              <WidgetList>
                {next.map((row) => (
                  <li key={row.id} className={ROW} data-appointment={row.id}>
                    <span className="w-12 shrink-0 text-body font-semibold tabular-nums text-ink">{clockOf(row.startsAt, zone)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-ink">{row.customerName}</span>
                      <span className="block truncate text-caption text-ink-3">{[row.items.map((item) => item.name).join(", "), staffOf(row)].filter(Boolean).join(" · ")}</span>
                    </span>
                    <Badge dot variant={TONE[row.status] ?? "neutral"}>{status(row.status)}</Badge>
                  </li>
                ))}
              </WidgetList>
            </div>
          ) : null}
        </div>
      )}
    </WidgetFrame>
  );
}
