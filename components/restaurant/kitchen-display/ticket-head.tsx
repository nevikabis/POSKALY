"use client";

import type { ReactNode } from "react";
import { Check } from "@/components/icons/i/check";
import { ChefHat } from "@/components/icons/i/chef-hat";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import { Flame } from "@/components/icons/i/flame";
import { Package } from "@/components/icons/i/package";
import { Printer } from "@/components/icons/i/printer";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Wine } from "@/components/icons/i/wine";
import { useTranslations } from "next-intl";
import type { LucideIcon } from "@/components/icons/types";
import { firedByFirstName } from "@/lib/restaurant/kitchen-board";
import type { KitchenStation, KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { AgeChip } from "./age-chip";
import type { TicketAge } from "./ticket-age";
import { TICKET_TYPE } from "./ticket-type";
import type { Density } from "./use-board-prefs";

const STATION_ICON: Record<KitchenStation["kind"], LucideIcon> = { cooking: ChefHat, bar: Wine, packaging: Package };

/** The icon of a station's kind, for the station tabs. */
export function stationIcon(kind: KitchenStation["kind"]): LucideIcon {
  return STATION_ICON[kind];
}

/** A flag on a ticket: a small round chip with an icon and a word. */
function Flag({ icon: Icon, className, children, ...data }: { icon: LucideIcon; className: string; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <span className={cn("inline-flex min-h-6 items-center gap-1 rounded-full px-2 text-small font-semibold", className)} {...data}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {children}
    </span>
  );
}

/**
 * POS-143: the top of a ticket card. First what a cook looks for: the table (or, for an order without one, its number) and
 * how long it has waited. Under it one small grey line with the rest (the kind of order, the station, who fired it,
 * the guests, how fast the kitchen took it), then the flags it carries, each a word with an icon: void, rush and re-fire in colour,
 * accepted and not printed without. The column says the ticket's state, so the head has no fill of its own.
 */
export function TicketHead({
  ticket,
  age,
  station,
  density,
  unprinted,
}: {
  ticket: KitchenTicket;
  age: TicketAge;
  /** Given on the every-station board: which station it is for. */
  station: Pick<KitchenStation, "name" | "kind"> | null;
  density: Density;
  unprinted: boolean;
}) {
  const t = useTranslations("restaurant.kitchen");
  const tr = useTranslations("restaurant.refire");
  const type = TICKET_TYPE[density];
  const isVoid = ticket.kind === "void";
  const isRush = ticket.priority === "rush" && !isVoid;
  const isRefire = ticket.kind === "refire";
  const orderType = ticket.orderType ?? null;
  const counter = orderType === "counter";
  const orderWords = orderType ? t(`orderType.${orderType}`) : null;
  const guests = ticket.guests && (orderType === "table" || orderType === "dine_in") ? ticket.guests : null;
  const staff = firedByFirstName(ticket);
  // CG-47 (D-500): how long the kitchen took to accept it, and to start it.
  const acceptedAfter = ticket.acceptedAt ? Math.max(0, Math.round((Date.parse(ticket.acceptedAt) - Date.parse(ticket.firedAt)) / 60_000)) : null;
  const startedAfter = ticket.preparingAt ? Math.max(0, Math.round((Date.parse(ticket.preparingAt) - Date.parse(ticket.firedAt)) / 60_000)) : null;
  const flagged = isVoid || isRush || isRefire || ticket.status === "accepted" || unprinted;
  // An order with no table is called by its number; a table's by the table.
  const numberFirst = counter || orderType === "pickup" || orderType === "delivery";
  const label = counter ? t("orderType.counter") : ticket.label;
  const lead = cn("min-w-0 break-words font-bold text-foreground", type.label);
  const second = cn("min-w-0 break-words font-medium text-ink-2 tabular-nums", type.number);

  return (
    <div className="flex flex-col gap-0.5 px-1" data-kitchen-head="">
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          {numberFirst ? (
            <>
              <span className={cn(lead, "tabular-nums")}>#{ticket.number}</span>
              <span className={second}>{label}</span>
            </>
          ) : (
            <>
              <span className={lead}>{label}</span>
              <span className={second}>#{ticket.number}</span>
            </>
          )}
        </p>
        <AgeChip level={age.level} word={age.level === "late" ? t("alerts.overdue") : null} showWord={density === "large"} className={type.age}>
          {age.text}
        </AgeChip>
      </div>

      {/* One line: a fact that does not fit goes whole, never cut in half. */}
      <p className={cn("flex h-[1lh] flex-wrap overflow-hidden text-ink-2 empty:hidden [&>span]:whitespace-nowrap [&>span+span]:before:mx-1 [&>span+span]:before:content-['·']", type.meta)} data-kitchen-facts="">
        {orderWords ? <span data-kitchen-order-type={orderType ?? undefined}>{counter ? `${orderWords} · ${ticket.label}` : orderWords}</span> : null}
        {station ? <span data-kitchen-station-name={station.name}>{station.name}</span> : null}
        {staff ? <span data-kitchen-fired-by={staff}>{staff}</span> : null}
        {guests ? <span data-kitchen-guests={String(guests)}>{t("guests", { count: guests })}</span> : null}
        {acceptedAfter !== null ? <span data-kitchen-accepted-after={acceptedAfter}>{t("timings.accepted", { count: acceptedAfter })}</span> : null}
        {startedAfter !== null ? <span data-kitchen-started-after={startedAfter}>{t("timings.started", { count: startedAfter })}</span> : null}
      </p>

      {flagged ? (
        <p className="flex flex-wrap gap-1 pt-1">
          {isVoid ? (
            <Flag icon={CircleSlash} className="bg-kds-late text-kds-on-solid" data-kitchen-void="">
              {t("void")}
            </Flag>
          ) : null}
          {isRush ? (
            <Flag icon={Flame} className="bg-kds-rush-fill text-kds-rush-ink" data-kitchen-rush="">
              {tr("rushBadge")}
            </Flag>
          ) : null}
          {isRefire ? (
            <Flag icon={RotateCcw} className="bg-kds-warm-fill text-kds-warm-ink" data-kitchen-refire="" data-kitchen-refire-reason={ticket.refireReason ?? undefined}>
              {ticket.refireReason ? `${tr("refireBadge")} · ${tr(`reasons.${ticket.refireReason}`)}` : tr("refireBadge")}
            </Flag>
          ) : null}
          {ticket.status === "accepted" ? (
            <Flag icon={Check} className="bg-muted text-foreground" data-kitchen-accepted="">
              {t("accepted")}
            </Flag>
          ) : null}
          {unprinted ? (
            <Flag icon={Printer} className="border border-border-strong text-foreground" data-kitchen-not-printed="">
              {t("print.notPrinted")}
            </Flag>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
