"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { hGet, type RoomCalendar } from "@/lib/hotel/hotel-api";
import type { RoomMapRoom } from "@/lib/hotel/room-map-view";
import { monthSpan, nightsInShort, roomNightsOf, type KnownNights, type RoomNight } from "@/lib/hotel/room-nights";
import { useHotelDates } from "@/lib/hotel/use-hotel-dates";

export interface RoomNightsRead {
  known: KnownNights;
  /** A month asked for could not be read. */
  error: unknown;
  /** Reads the months not asked for yet. */
  need: (months: readonly string[]) => void;
  /** Reads every month asked for again; the nights shown stay until the answer is in. */
  refresh: () => void;
}

/**
 * POS-134: a room's nights, read a month at a time from the room calendar (whoever sees the calendar sees the same names here). Read
 * again when the room's own guest or booking changes. An answer to an older question is dropped.
 */
export function useRoomNights(branchId: string, room: RoomMapRoom, today: string): RoomNightsRead {
  const [months, setMonths] = useState<Readonly<Record<string, readonly RoomNight[]>>>({});
  const [failed, setFailed] = useState<Readonly<Record<string, unknown>>>({});
  const asked = useRef(new Map<string, number>());

  const read = useCallback(
    async (month: string) => {
      const span = monthSpan(month, today);
      if (!span) return;
      const ask = (asked.current.get(month) ?? 0) + 1;
      asked.current.set(month, ask);
      try {
        const nights = roomNightsOf(await hGet<RoomCalendar>("/calendar", { locationId: branchId, ...span }), room.id);
        if (asked.current.get(month) !== ask) return;
        setMonths((all) => ({ ...all, [month]: nights }));
        setFailed(({ [month]: _read, ...rest }) => rest);
      } catch (error) {
        if (asked.current.get(month) === ask) setFailed((all) => ({ ...all, [month]: error }));
      }
    },
    [branchId, room.id, today],
  );
  const need = useCallback((wanted: readonly string[]) => wanted.forEach((month) => (asked.current.has(month) ? undefined : void read(month))), [read]);
  const refresh = useCallback(() => [...asked.current.keys()].forEach((month) => void read(month)), [read]);

  const now = [room.state, room.stay?.reservationId, room.stay?.version, room.arrival?.reservationId, room.arrival?.version].join("/");
  useEffect(() => refresh(), [now, refresh]);

  const known = useMemo(() => new Map(Object.values(months).flatMap((nights) => nights.map((night) => [night.night, night] as const))), [months]);
  return { known, error: Object.values(failed)[0] ?? null, need, refresh };
}

/** What a night, and a run of nights, says in words. */
export function useNightWords() {
  const t = useTranslations("hotel.roomMap.nights");
  const dates = useHotelDates();
  /** "Booked 13 to 16 Dec, Ahmed Yusuf", "Out of order", "Free". */
  const about = ({ state, cell }: RoomNight): string => (cell ? t(state === "occupied" ? "occupied" : "booked", { dates: dates.stay(cell.arrival, cell.departure), name: cell.name }) : t(state === "free" ? "free" : "out"));
  /** "Free until 13 Dec"; "Booked 8 to 10 Dec, Rahim. Free from 10 Dec". */
  const inShort = (shown: readonly RoomNight[]): string => {
    const short = nightsInShort(shown);
    if (!short) return "";
    const { first, until, freeFrom } = short;
    if (first.state === "free") return until ? t("freeUntil", { day: dates.short(until) }) : t("freeAll", { count: shown.length });
    return freeFrom ? t("thenFree", { now: about(first), day: dates.short(freeFrom) }) : about(first);
  };
  return { t, dates, about, inShort };
}
