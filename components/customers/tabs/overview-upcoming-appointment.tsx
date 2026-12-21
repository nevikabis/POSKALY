"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Button } from "@/components/ui/button";
import { useShell } from "@/components/shell/shell-provider";
import { listAppointments, type Appointment } from "@/components/appointments/appointments-client";
import { relative, whenLabel, zoneOrLocal } from "@/components/appointments/format";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { servicesOf, staffOf } from "./appointments-tab";

/**
 * The overview's "Upcoming appointment" line: the customer's next visit still to come (requested, confirmed,
 * checked in or under way), on the business's clock, with its services and who does them; "Appointments" opens the tab.
 * Nothing is drawn while there is none or the read fails (the tab says why).
 */
export function CustomerUpcomingAppointment({ customerId, onOpen }: { customerId: string; onOpen: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const zone = zoneOrLocal(useShell()?.timezone);
  const [next, setNext] = useState<Appointment | null>(null);

  useEffect(() => {
    let live = true;
    // From an hour back: a visit that started a moment ago and is still under way is still the one to show.
    listAppointments({ customerId, status: "live", from: new Date(Date.now() - 60 * 60 * 1000).toISOString(), order: "asc", limit: 1 })
      .then((page) => {
        if (live) setNext(page.items[0] ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [customerId]);

  if (!next) return null;
  const detail = [servicesOf(next), staffOf(next) ? tSafe("customers.appointments.withStaff", "with {names}", { names: staffOf(next) }) : ""].filter(Boolean).join(" ");
  return (
    <div className="border-border bg-card flex flex-wrap items-center gap-3 rounded-card border px-4 py-3" data-testid="customer-upcoming-appointment">
      <CalendarClock className="text-muted-foreground size-5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground text-xs">{tSafe("customers.appointments.upcomingLine", "Upcoming appointment")}</p>
        <p className="truncate text-sm font-medium">
          {whenLabel(next.startsAt, zone, locale)}
          <span className="text-muted-foreground font-normal"> · {relative(next.startsAt)}</span>
        </p>
        {detail ? <p className="text-muted-foreground truncate text-xs">{detail}</p> : null}
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={onOpen}>
        {tSafe("customers.tabs.appointments", "Appointments")}
      </Button>
    </div>
  );
}
