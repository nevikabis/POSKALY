"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AlarmClock } from "@/components/icons/i/alarm-clock";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { columnSummary, isStale, type BoardColumn, type WaitContext } from "@/lib/restaurant/kitchen-board";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { useAgeWords } from "./ticket-age";
import { TicketStack } from "./ticket-stack";
import type { Density } from "./use-board-prefs";

/** How many of a column's cards sit below what its scroll area shows; measured as it scrolls and as it fills. */
function useCardsBelow(area: RefObject<HTMLElement | null>, watch: number): number {
  const [below, setBelow] = useState(0);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const measure = () => {
      const bottom = element.scrollTop + element.clientHeight;
      setBelow([...element.querySelectorAll<HTMLElement>("[data-kitchen-ticket]")].filter((card) => card.offsetTop >= bottom).length);
    };
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(element);
    // The cards find their places after they are measured: the stack's own height says when.
    if (element.firstElementChild) resize?.observe(element.firstElementChild);
    return () => {
      element.removeEventListener("scroll", measure);
      resize?.disconnect();
    };
  }, [area, watch]);
  return below;
}

/** A ticket's shape in grey, drawn while the board is read: static, nothing shimmers. */
function TicketSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-control border border-border bg-card p-3" aria-hidden data-kitchen-skeleton="">
      <Skeleton className="h-6 w-1/2 animate-none" />
      <Skeleton className="h-4 w-3/4 animate-none" />
      <Skeleton className="h-4 w-2/3 animate-none" />
      <Skeleton className="h-11 animate-none rounded-full" />
    </div>
  );
}

/**
 * POS-143: how many cards stand side by side in a column from 1024 px, by the column and the cards' size. The lanes are about
 * as wide in every column (the board's own tracks in `BOARD_LANES` follow them): New holds the most tickets and Ready the
 * fewest, so New gets the most lanes. Whole class names.
 */
const LANES: Readonly<Record<Density, Readonly<Record<BoardColumn, string>>>> = {
  compact: {
    new: "lg:grid-cols-2 2xl:grid-cols-3",
    preparing: "lg:grid-cols-1 xl:grid-cols-2",
    ready: "lg:grid-cols-1 min-[1800px]:grid-cols-2",
  },
  large: { new: "lg:grid-cols-1 2xl:grid-cols-2", preparing: "lg:grid-cols-1", ready: "lg:grid-cols-1" },
};

/** The board's three tracks from 1024 px: each column as wide as its lanes. */
export const BOARD_LANES: Readonly<Record<Density, string>> = {
  compact: "lg:grid-cols-[2fr_1fr_1fr] xl:grid-cols-[2fr_2fr_1fr] 2xl:grid-cols-[3fr_2fr_1fr] min-[1800px]:grid-cols-[3fr_2fr_2fr]",
  large: "lg:grid-cols-3 2xl:grid-cols-[2fr_1fr_1fr]",
};

/** Under 1024 px one column shows, and its cards take as many lanes as fit. */
const NARROW_LANES: Readonly<Record<Density, string>> = {
  compact: "grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))]",
  large: "grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))]",
};

/**
 * POS-032: one column of the board. POS-143: a quiet panel: its name and how many tickets it holds, with how many are late
 * (or how long the oldest has waited) at the end, the tickets side by side under it, and the words of an empty or
 * still-unread column. A long column scrolls by itself; when cards sit below its fold a line says how many.
 */
export function BoardColumn({
  column,
  tickets,
  now,
  waits,
  loading,
  selected,
  density,
  renderTicket,
  onClearStale,
  clearing,
}: {
  column: BoardColumn;
  tickets: readonly KitchenTicket[];
  now: number;
  waits: WaitContext;
  loading: boolean;
  /** On a narrow screen only the chosen column shows; from 1024 px every column does. */
  selected: boolean;
  density: Density;
  renderTicket: (ticket: KitchenTicket) => ReactNode;
  /** Marks these tickets served (they stay in Recall). */
  onClearStale: (tickets: readonly KitchenTicket[]) => void;
  clearing: boolean;
}) {
  const t = useTranslations("restaurant.kitchen");
  const wordsOf = useAgeWords();
  const area = useRef<HTMLDivElement>(null);
  const current = tickets.filter((ticket) => !isStale(ticket, now, waits.today));
  const stale = tickets.filter((ticket) => isStale(ticket, now, waits.today));
  const summary = columnSummary(column, current, now, waits);
  const below = useCardsBelow(area, tickets.length);
  const empty = !loading && tickets.length === 0;
  const scrollOnePage = () => {
    const element = area.current;
    if (!element) return;
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollBy({ top: element.clientHeight * 0.9, behavior: calm ? "auto" : "smooth" });
  };

  return (
    <section className={cn("min-h-0 min-w-0 flex-col lg:flex lg:rounded-card lg:bg-muted/70 lg:px-2", selected ? "flex" : "hidden")} aria-labelledby={`kitchen-column-${column}`} aria-busy={loading} data-kitchen-column={column}>
      <div className="flex shrink-0 items-center gap-2 max-lg:pb-2 lg:h-11 lg:px-1">
        {/* Under 1024 px the column switch above already names the column and counts it: only its summary stays. */}
        <h2 id={`kitchen-column-${column}`} className="shrink-0 text-title-2 text-foreground max-lg:sr-only">
          {t(`columns.${column}`)}
        </h2>
        {current.length > 0 ? (
          <span className="hidden text-title-2 tabular-nums text-ink-2 lg:inline" data-kitchen-count={current.length}>
            {current.length}
          </span>
        ) : null}
        {summary.overdue > 0 ? (
          <span className="ms-auto inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-body font-semibold text-kds-late" data-kitchen-summary="overdue">
            <AlarmClock className="size-4" aria-hidden />
            {t("overdueCount", { count: summary.overdue })}
          </span>
        ) : summary.oldestMinutes !== null ? (
          <span className="ms-auto min-w-0 truncate whitespace-nowrap text-small text-ink-2" data-kitchen-summary="oldest">
            {t("oldest", { time: wordsOf(summary.oldestMinutes).text })}
          </span>
        ) : null}
      </div>

      <div ref={area} className="relative min-h-0 flex-1 lg:overflow-y-auto lg:pb-2">
        {empty ? (
          <p className="px-1 py-8 text-center text-body text-ink-2" data-kitchen-empty={column}>
            {t(`emptyColumn.${column}`)}
          </p>
        ) : (
          <div>
            {stale.length > 0 ? (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-control bg-card px-3 py-1 text-body text-ink-2" data-kitchen-stale-banner={stale.length}>
                <p className="flex items-center gap-2 font-medium text-foreground">
                  <CalendarClock className="size-4 shrink-0 text-ink-3" aria-hidden />
                  {t("stale.banner", { count: stale.length })}
                </p>
                <Button type="button" variant="quiet" className="h-11 px-2.5 text-body font-semibold text-foreground" loading={clearing} onClick={() => onClearStale(stale)} data-kitchen-clear-stale="">
                  {t("stale.clear")}
                </Button>
              </div>
            ) : null}
            <TicketStack className={cn(NARROW_LANES[density], LANES[density][column])}>
              {loading ? [0, 1].map((each) => <TicketSkeleton key={`skeleton-${each}`} />) : null}
              {[...current, ...stale].map((ticket) => renderTicket(ticket))}
            </TicketStack>
          </div>
        )}
      </div>

      {/* Below the scroll area, not over it: it never covers a card's button. */}
      {below > 0 ? (
        <Button type="button" variant="quiet" className="hidden h-11 w-full shrink-0 text-body lg:inline-flex" onClick={scrollOnePage} data-kitchen-more-below={below}>
          {t("moreBelow", { count: below })}
          <ArrowDown className="size-4" aria-hidden />
        </Button>
      ) : null}
    </section>
  );
}
