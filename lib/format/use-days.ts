"use client";

import { useMemo } from "react";
import { useFormatter } from "next-intl";
import { useShell } from "@/components/shell/shell-provider";

export interface Days {
  /** "Mon 7 Dec" (with the year only when it is not this year). */
  day: (day: string) => string;
  /** "7 Dec". */
  short: (day: string) => string;
  /** "7 to 9 Dec", "30 Dec to 2 Jan"; one day alone is "7 Dec". */
  range: (from: string, to: string) => string;
  /** An instant on the shop's clock: "7 Dec, 14:05". */
  at: (instant: string) => string;
  /** The same instant in a list of one day: "14:05". */
  time: (instant: string) => string;
  /** The server's own words with their days in words: "Room 109, night of 2026-12-08" reads "Room 109, night of 8 Dec". */
  inText: (text: string) => string;
}

/** A stored day read as that day, never shifted by a time zone. */
const dayOf = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00Z`);

/**
 * Days and moments in words (POS-096, POS-107 S8): `12/07/2026` is two different days in two countries, and `2026-12-07` is
 * nobody's. A day (`YYYY-MM-DD`) is never shifted by a time zone; a moment (`at`) is told on the shop's clock.
 *
 * `const days = useDays(); days.day(event.day); days.range(from, to); days.at(sale.createdAt)`
 */
export function useDays(): Days {
  const format = useFormatter();
  const timeZone = useShell()?.timezone ?? undefined;
  return useMemo(() => {
    const year = new Date().getUTCFullYear();
    const part = (day: string, options: { weekday?: "short"; month?: "short" }) => format.dateTime(dayOf(day), { ...options, timeZone: "UTC" });
    const plain = (day: string, withMonth: boolean) => {
      const number = String(dayOf(day).getUTCDate());
      const words = [number, ...(withMonth ? [part(day, { month: "short" })] : []), ...(withMonth && dayOf(day).getUTCFullYear() !== year ? [String(dayOf(day).getUTCFullYear())] : [])];
      return words.join(" ");
    };
    const zone = timeZone ? { timeZone } : {};
    const time = (when: Date) => format.dateTime(when, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...zone });
    return {
      time: (instant) => time(new Date(instant)),
      day: (day) => `${part(day, { weekday: "short" })} ${plain(day, true)}`,
      short: (day) => plain(day, true),
      range: (from, to) => (from === to ? plain(to, true) : `${plain(from, from.slice(0, 7) !== to.slice(0, 7))} to ${plain(to, true)}`),
      inText: (text) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => plain(day, true)),
      at: (instant) => {
        const when = new Date(instant);
        const date = [format.dateTime(when, { day: "numeric", ...zone }), format.dateTime(when, { month: "short", ...zone }), ...(when.getUTCFullYear() === year ? [] : [format.dateTime(when, { year: "numeric", ...zone })])].join(" ");
        return `${date}, ${time(when)}`;
      },
    };
  }, [format, timeZone]);
}
