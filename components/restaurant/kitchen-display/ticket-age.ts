import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ageLevelOf, ageWords, minutesWaiting, staleDays, type AgeLevel, type WaitContext } from "@/lib/restaurant/kitchen-board";
import type { KitchenTicket } from "@/lib/restaurant/restaurant-view";

/** POS-032: how a card says its ticket's age: the level that colours it, the words, the words for a screen reader. */
export interface TicketAge {
  level: AgeLevel;
  /** At the head's end: "6 min", "2 h 13", "14 days", "Tue"; in Ready, how long it has waited at the pass. */
  text: string;
  /** For the card's spoken label: "24 minutes", "Tuesday". */
  spoken: string;
}

type TicketTimes = Pick<KitchenTicket, "firedAt" | "readyAt" | "businessDay" | "kind" | "status">;

/** A wait of so many minutes in words, in the screen's language: "12 min", "1 h 05"; from a day on, whole days. */
export function useAgeWords(): (minutes: number) => { text: string; spoken: string } {
  const t = useTranslations("restaurant.kitchen");
  return useCallback(
    (minutes) => {
      const age = ageWords(minutes);
      if (age?.unit === "minutes") return { text: t("minutes", { count: age.minutes }), spoken: t("spoken.minutes", { count: age.minutes }) };
      if (age?.unit === "hours") return { text: t("ageHours", { hours: age.hours, minutes: String(age.minutes).padStart(2, "0") }), spoken: t("spoken.hours", { hours: age.hours, minutes: age.minutes }) };
      const days = t("ageDays", { count: Math.floor(minutes / (24 * 60)) });
      return { text: days, spoken: days };
    },
    [t],
  );
}

/** The words for a ticket's age, in the screen's language. */
export function useTicketAge(now: number, context: WaitContext): (ticket: TicketTimes) => TicketAge {
  const t = useTranslations("restaurant.kitchen");
  const locale = useLocale();
  const wordsOf = useAgeWords();
  return useCallback(
    (ticket) => {
      const level = ageLevelOf(ticket, now, context);
      if (level === "stale") {
        const days = staleDays(ticket.businessDay, context.today);
        const weekday = (style: "short" | "long") => new Intl.DateTimeFormat(locale, { weekday: style, timeZone: "UTC" }).format(Date.parse(`${ticket.businessDay}T00:00:00Z`));
        if (days === 1) return { level, text: t("stale.yesterday"), spoken: t("stale.yesterday") };
        if (days < 7) return { level, text: weekday("short"), spoken: weekday("long") };
        return { level, text: t("stale.days", { count: days }), spoken: t("stale.days", { count: days }) };
      }
      if (ticket.status === "ready") {
        const age = wordsOf(minutesWaiting(ticket.readyAt ?? ticket.firedAt, now));
        return { level, text: age.text, spoken: t("spoken.atThePass", { time: age.spoken }) };
      }
      const age = wordsOf(minutesWaiting(ticket.firedAt, now));
      return { level, text: age.text, spoken: age.spoken };
    },
    [now, context, locale, t, wordsOf],
  );
}
