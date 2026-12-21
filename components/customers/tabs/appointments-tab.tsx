"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { PlainButton } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadErrorState } from "@/components/common/empty-state";
import { StatusMark } from "@/components/patterns/status-mark";
import { useShell } from "@/components/shell/shell-provider";
import { AppointmentDrawer, type DrawerMode } from "@/components/appointments/appointment-drawer";
import { listAppointments, type Appointment } from "@/components/appointments/appointments-client";
import { num, relative, whenLabel, zoneOrLocal } from "@/components/appointments/format";
import { APPOINTMENT_STATES, APPOINTMENT_STATE_WORDS } from "@/components/appointments/states";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useNow } from "@/hooks/use-now";
import { hasPermission } from "@/lib/access/permissions";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { CustomerTabContext } from "../customer-tabs";

/** The statuses of a visit still to come (the appointments list's `live`). */
export const LIVE_APPOINTMENT_STATUSES: ReadonlySet<string> = new Set(["requested", "confirmed", "checked_in", "in_progress"]);

/** How many of a customer's appointments the tab reads (the list API's most). */
const TAB_LIMIT = 200;

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; items: Appointment[]; total: number };

/** The services of an appointment, each once (a service that needs more resources has extra lines with the same name). */
export const servicesOf = (appointment: Appointment) => [...new Set(appointment.items.map((item) => item.name))].join(", ");
/** Who does it, each once. */
export const staffOf = (appointment: Appointment) => [...new Set(appointment.items.map((item) => item.employeeName).filter(Boolean))].join(", ");

/**
 * The customer's appointments (businesses with the appointments module, for `appointments.view`): upcoming
 * first (soonest first), then past visits (latest first), then cancelled and no-shows. Each row says when (on the business's
 * clock), the services, who does them, the status and the total, and opens the appointment's own drawer here, as the
 * appointments list does (read-only use of the appointments screens: their actions, their reload).
 */
export function CustomerAppointmentsTab({ customer, permissions }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const shell = useShell();
  const zone = zoneOrLocal(shell?.timezone);
  const fp = useCurrencyFormatter();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [drawer, setDrawer] = useState<DrawerMode>(null);
  const [locationId, setLocationId] = useState("");

  const fetchRows = useCallback(async () => {
    try {
      const page = await listAppointments({ customerId: customer.id, order: "desc", limit: TAB_LIMIT });
      setLoad({ state: "ready", items: page.items, total: page.total });
    } catch (caught) {
      setLoad({ state: "error", message: describeApiError(caught, tSafe("customers.appointments.loadFailed", "Could not load this customer's appointments")) });
    }
  }, [customer.id, tSafe]);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  const now = useNow(60_000);
  const sections = useMemo(() => {
    if (load.state !== "ready") return null;
    const upcoming = load.items.filter((row) => LIVE_APPOINTMENT_STATUSES.has(row.status) && new Date(row.endsAt).getTime() >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const off = load.items.filter((row) => row.status === "cancelled" || row.status === "no_show");
    const past = load.items.filter((row) => !upcoming.includes(row) && !off.includes(row));
    return [
      { key: "upcoming", title: tSafe("customers.appointments.upcoming", "Upcoming"), rows: upcoming },
      { key: "past", title: tSafe("customers.appointments.past", "Past"), rows: past },
      { key: "cancelled", title: tSafe("customers.appointments.cancelled", "Cancelled and no-shows"), rows: off },
    ].filter((section) => section.rows.length > 0);
  }, [load, now, tSafe]);

  const canBook = hasPermission(permissions, "appointments.book");
  const canManage = hasPermission(permissions, "appointments.manage");
  const canRecord = (shell?.features ? shell.features.includes("clinic.records") : false) && hasPermission(permissions, ["clinic.record_vitals", "clinic.write_notes"]);
  const statusWord = (status: string) => tSafe(`cg3Appointments.status.${status}`, APPOINTMENT_STATE_WORDS[status] ?? status);
  const open = (row: Appointment) => {
    setLocationId(row.locationId);
    setDrawer({ kind: "view", id: row.id });
  };

  return (
    <div className="space-y-4" data-testid="customer-appointments-tab">
      {load.state === "error" ? (
        <LoadErrorState variant="inline" title={load.message} retryLabel={tSafe("customers.overview.retry", "Retry")} onRetry={() => void fetchRows()} />
      ) : load.state === "loading" || sections === null ? (
        <Skeleton className="h-48 w-full rounded-card" />
      ) : sections.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<CalendarClock />}
          title={tSafe("customers.appointments.empty", "No appointments yet")}
          description={tSafe("customers.appointments.emptyHelp", "Appointments booked for this customer on the calendar or the booking page show here.")}
        />
      ) : (
        sections.map((section) => (
          <Card key={section.key} data-testid={`customer-appointments-${section.key}`}>
            <CardHeader>
              <CardTitle>
                {section.title} <span className="text-muted-foreground font-normal tabular-nums">{section.rows.length.toLocaleString(locale)}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("customers.appointments.when", "When")}</TableHead>
                    <TableHead>{tSafe("customers.appointments.services", "Services")}</TableHead>
                    <TableHead>{tSafe("customers.appointments.staff", "Staff")}</TableHead>
                    <TableHead>{tSafe("customers.appointments.status", "Status")}</TableHead>
                    <TableHead className="text-end">{tSafe("customers.appointments.total", "Total")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {section.rows.map((row) => (
                    <TableRow key={row.id} className="cursor-pointer" onClick={() => open(row)} data-testid={`customer-appointment-${row.id}`}>
                      <TableCell className="whitespace-nowrap">
                        <PlainButton
                          type="button"
                          className="text-start underline-offset-4 hover:underline focus-visible:underline"
                          onClick={(event) => {
                            event.stopPropagation();
                            open(row);
                          }}
                        >
                          <span className="block">{whenLabel(row.startsAt, zone, locale)}</span>
                          <span className="text-muted-foreground block font-mono text-xs">
                            {row.number}
                            {section.key === "upcoming" && (row.status === "requested" || row.status === "confirmed") ? ` · ${relative(row.startsAt)}` : ""}
                          </span>
                        </PlainButton>
                      </TableCell>
                      <TableCell>{servicesOf(row) || "–"}</TableCell>
                      <TableCell>{staffOf(row) || "–"}</TableCell>
                      <TableCell>
                        <StatusMark entry={APPOINTMENT_STATES[row.status]!} look="cell" label={statusWord(row.status)} />
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{fp(num(row.total))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ))
      )}
      {load.state === "ready" && load.total > load.items.length ? (
        <p className="text-muted-foreground text-xs">
          {tSafe("customers.appointments.latestOnly", "Showing the latest {shown} of {total} appointments.", { shown: load.items.length, total: load.total })}
        </p>
      ) : null}
      <AppointmentDrawer
        mode={drawer}
        zone={zone}
        locationId={locationId}
        canBook={canBook}
        canManage={canManage}
        canRecord={canRecord}
        onClose={() => setDrawer(null)}
        onChanged={() => void fetchRows()}
      />
    </div>
  );
}
