"use client";

import { useState } from "react";
import { useFormatter } from "next-intl";
import { useRoving } from "@/components/layout-plan/use-roving";
import { Button } from "@/components/ui/button";
import { addDays } from "@/lib/hotel/hotel-api";
import { ROOM_STATE_LOOK } from "@/lib/hotel/room-map-view";
import type { NightState, RoomNight } from "@/lib/hotel/room-nights";
import { cn } from "@/lib/utils";
import { roomTone } from "./room-tile";
import { useNightWords, type RoomNightsRead } from "./use-room-nights";

/** How many nights the strip shows: two rows of a week. */
export const STRIP_NIGHTS = 14;

/** A night's fill, ink and edge: a room's in that state, the free ones lighter so that the taken ones stand out. */
export const nightTone = (state: NightState): string => (state === "free" ? "bg-table-free-fill/45 border-table-free/40 text-table-free-ink" : roomTone({ state }));

/**
 * POS-134: the chosen room's next 14 nights in two rows of a week, each with its day, its state's colour and sign, and one line that
 * says it in words. A free night tapped is the arrival (`onArrive`; without it the nights are only shown); a taken one says whose it is.
 */
export function RoomNightsStrip({ nights, today, chosen, onArrive, onSeeAll }: { nights: RoomNightsRead; today: string; chosen: { arrival: string; departure: string } | null; onArrive?: (night: string) => void; onSeeAll: () => void }) {
  const { t, dates, about, inShort } = useNightWords();
  const format = useFormatter();
  const [asked, setAsked] = useState<string | null>(null);
  const days = Array.from({ length: STRIP_NIGHTS }, (_, index) => addDays(today, index));
  const shown = days.flatMap((day) => nights.known.get(day) ?? []);
  const rove = useRoving(days);
  const part = (day: string, options: { weekday?: "short"; month?: "short" }) => format.dateTime(new Date(`${day}T00:00:00Z`), { ...options, timeZone: "UTC" });
  const tapped = asked ? nights.known.get(asked) : undefined;
  const whole = shown.length === days.length;

  const tap = (entry: RoomNight) => {
    setAsked(entry.state === "free" ? null : entry.night);
    if (entry.state === "free") onArrive?.(entry.night);
  };
  return (
    <section aria-label={t("title", { count: STRIP_NIGHTS })} data-room-nights="">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <h3 className="text-small font-semibold text-foreground">{t("title", { count: STRIP_NIGHTS })}</h3>
        <Button type="button" variant="link" size={null} className="min-h-11 text-small font-semibold" onClick={onSeeAll} data-room-all-dates="">{t("seeAll")}</Button>
      </div>
      {nights.error && !whole ? (
        <div className="flex items-center justify-between gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink" role="status">
          {t("failed")}
          <Button type="button" size="sm" variant="secondary" onClick={nights.refresh}>{t("retry")}</Button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-7 gap-1" role="group" aria-label={t("title", { count: STRIP_NIGHTS })} aria-busy={!whole} {...rove.containerProps}>
            {days.slice(0, 7).map((day) => <span key={`head-${day}`} aria-hidden className="text-center text-caption text-ink-2">{part(day, { weekday: "short" })}</span>)}
            {days.map((day) => {
              const entry = nights.known.get(day);
              if (!entry) return <span key={day} className="h-12 rounded-control bg-muted" />;
              const Icon = ROOM_STATE_LOOK[entry.state].icon;
              const on = chosen !== null && day >= chosen.arrival && day < chosen.departure;
              return (
                <Button
                  key={day}
                  type="button"
                  variant={null}
                  size={null}
                  {...rove.item(day)}
                  aria-pressed={entry.state === "free" && onArrive ? on : undefined}
                  aria-label={t("night", { day: dates.day(day), state: about(entry) })}
                  onClick={() => tap(entry)}
                  className={cn("flex h-12 min-w-0 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-control border px-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring", nightTone(entry.state), on && "ring-2 ring-foreground")}
                  data-night={day}
                  data-night-state={entry.state}
                >
                  <span className="whitespace-nowrap text-small font-semibold leading-none tabular-nums">{day.endsWith("-01") ? dates.short(day) : Number(day.slice(8))}</span>
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                </Button>
              );
            })}
          </div>
          <p className="mt-2 min-h-5 text-small font-semibold text-foreground" aria-live="polite" data-room-nights-line="">{tapped && tapped.state !== "free" ? about(tapped) : whole ? inShort(shown) : t("loading")}</p>
          {onArrive && chosen === null && shown.some((entry) => entry.state === "free") ? <p className="text-small text-ink-2">{t("tapFree")}</p> : null}
        </>
      )}
    </section>
  );
}
