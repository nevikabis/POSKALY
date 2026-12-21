"use client";

import { Printer } from "@/components/icons/i/printer";
import { useTranslations } from "next-intl";
import { minutesWaiting } from "@/lib/restaurant/kitchen-board";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";

/**
 * CG-KP (D-473): the branch's kitchen tickets that no till printed for their printer stations a minute after they were
 * fired (`isUnprinted`): their number, station, table or order, and how long ago, with what to do. The kitchen display
 * shows those of the stations it does not draw (a printer-only station's tickets are paper only), Restaurant → Tables
 * all of them. Nothing when there are none.
 */
export function UnprintedTickets({ tickets, stationNames, now, className }: { tickets: readonly KitchenTicket[]; stationNames: ReadonlyMap<string, string>; now: number; className?: string }) {
  const t = useTranslations("restaurant.kitchen.print");
  if (tickets.length === 0) return null;
  return (
    <section role="status" className={cn("rounded-control border border-status-warning-line bg-status-warning-soft px-4 py-3 text-small text-status-warning-ink", className)} data-unprinted-tickets={tickets.length}>
      <h2 className="flex items-center gap-2 font-medium">
        <Printer className="size-4 shrink-0" aria-hidden />
        {t("unprintedTitle", { count: tickets.length })}
      </h2>
      <ul className="mt-2 flex flex-wrap gap-2">
        {tickets.map((ticket) => (
          <li key={ticket.id} className="rounded-full border border-status-warning-line bg-card/70 px-2.5 py-0.5 tabular-nums" data-unprinted-ticket={ticket.number}>
            {t("unprintedItem", { number: ticket.number, station: stationNames.get(ticket.stationId) ?? "—", label: ticket.label, minutes: minutesWaiting(ticket.firedAt, now) })}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-caption opacity-90">{t("unprintedHint")}</p>
    </section>
  );
}
