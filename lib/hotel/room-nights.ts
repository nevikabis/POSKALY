import { addDays, type CalendarCell, type RoomCalendar } from "@/lib/hotel/hotel-api";
import type { RoomState } from "@/lib/hotel/room-map-view";

/**
 * POS-134: one room's nights, read from the room calendar, and the choice of a stay on them (pure). A night is named by the day it
 * begins: a guest of the 12th to the 14th has the nights of the 12th and 13th, so the 14th is free for the next guest to arrive.
 */

/** The states of the room map a night can be in, so a night looks as a room in that state does. */
export type NightState = Extract<RoomState, "free" | "booked" | "occupied" | "out_of_order">;

export interface RoomNight {
  night: string;
  state: NightState;
  /** Whose night it is; null: nobody's. */
  cell: CalendarCell | null;
}

/** The nights read so far, by their day. A night that is not in it is not known yet. */
export type KnownNights = ReadonlyMap<string, RoomNight>;

/** A stay being chosen: the arrival first, then the departure. */
export interface StayChoice {
  arrival: string | null;
  departure: string | null;
}

/**
 * The nights of one room out of the branch's calendar. Out of order wins over a booking, as it does when a room is booked. A booking by
 * type holds a night here without having this room: the server moves it when another room of its type is free that night, so such a
 * night is free.
 */
export function roomNightsOf(calendar: Pick<RoomCalendar, "days" | "rooms">, roomId: string): RoomNight[] {
  const room = calendar.rooms.find((entry) => entry.id === roomId);
  if (!room) return [];
  const others = calendar.rooms.filter((entry) => entry.id !== roomId && entry.roomType.id === room.roomType.id);
  const canMove = (night: string) => others.some((other) => !other.outOfOrderNights.includes(night) && !other.cells.some((cell) => cell.night === night));
  return calendar.days.map((night) => {
    if (room.outOfOrderNights.includes(night)) return { night, state: "out_of_order", cell: null };
    const cell = room.cells.find((entry) => entry.night === night);
    if (!cell || (!cell.assigned && canMove(night))) return { night, state: "free", cell: null };
    return { night, state: cell.status === "in_house" ? "occupied" : "booked", cell };
  });
}

const isFree = (nights: KnownNights, night: string) => nights.get(night)?.state === "free";

/** Days from one to another. */
export const nightsBetween = (arrival: string, departure: string) => Math.round((Date.parse(departure) - Date.parse(arrival)) / 86_400_000);

/** The first night of a stay that is known not to be free. */
export function firstTaken(nights: KnownNights, arrival: string, departure: string): RoomNight | null {
  for (let night = arrival; night < departure; night = addDays(night, 1)) {
    const known = nights.get(night);
    if (known && known.state !== "free") return known;
  }
  return null;
}

/** Every night of a stay is known and free. */
export function allFree(nights: KnownNights, arrival: string, departure: string): boolean {
  for (let night = arrival; night < departure; night = addDays(night, 1)) if (!isFree(nights, night)) return false;
  return arrival < departure;
}

/** The last day a guest who arrives on a free night can leave: the day of the next night that is not free (or not read yet). */
export function leaveBy(nights: KnownNights, arrival: string): string {
  let day = arrival;
  while (isFree(nights, day)) day = addDays(day, 1);
  return day;
}

/** A stay from a free night, as long as asked or as long as the room is free; null: that night is not free. */
export function arriveOn(nights: KnownNights, arrival: string, count: number): { arrival: string; departure: string } | null {
  if (!isFree(nights, arrival)) return null;
  const asked = addDays(arrival, Math.max(1, count));
  const last = leaveBy(nights, arrival);
  return { arrival, departure: asked < last ? asked : last };
}

/** The free dates of the same length nearest to the arrival asked (the later on a tie), not before `today`. */
export function nearestFree(nights: KnownNights, arrival: string, departure: string, today: string): { arrival: string; departure: string } | null {
  const count = nightsBetween(arrival, departure);
  for (let away = 1; away <= 62; away += 1) {
    for (const start of [addDays(arrival, away), addDays(arrival, -away)]) {
      if (start >= today && allFree(nights, start, addDays(start, count))) return { arrival: start, departure: addDays(start, count) };
    }
  }
  return null;
}

/**
 * A day tapped while a stay is chosen: the arrival, then the departure. The departure may be a day whose own night is taken (the next
 * guest arrives as this one leaves); a stay over a taken night cannot be made: a free day behind one is a new arrival.
 */
export function pickDay(choice: StayChoice, day: string, nights: KnownNights): StayChoice {
  if (choice.arrival && !choice.departure && day > choice.arrival && allFree(nights, choice.arrival, day)) return { arrival: choice.arrival, departure: day };
  return isFree(nights, day) ? { arrival: day, departure: null } : choice;
}

/** Whether a tap on the day would do anything (`pickDay`). */
export const canPick = (choice: StayChoice, day: string, nights: KnownNights): boolean => pickDay(choice, day, nights) !== choice;

/** What the first nights say in a line: how the first one is, until when, and the next free night. */
export function nightsInShort(shown: readonly RoomNight[]): { first: RoomNight; until: string | null; freeFrom: string | null } | null {
  const first = shown[0];
  if (!first) return null;
  // A free run ends at any other state; a run out of order ends where the room is back.
  const until = shown.find((entry) => entry.state !== first.state)?.night ?? null;
  return { first, until, freeFrom: first.state === "free" ? first.night : (shown.find((entry) => entry.state === "free")?.night ?? null) };
}

// ------------------------------------------------------------------ months ("2026-12")

export const monthOf = (day: string) => day.slice(0, 7);

export function addMonths(month: string, count: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 7);
}

/** Every month from a day's to another's. */
export function monthsBetween(from: string, to: string): string[] {
  const months = [monthOf(from)];
  while (months[months.length - 1]! < monthOf(to)) months.push(addMonths(months[months.length - 1]!, 1));
  return months;
}

/** The days of a month that can still be booked: from today in this month. Null: the month is over. */
export function monthSpan(month: string, today: string): { fromDay: string; days: number } | null {
  const end = `${addMonths(month, 1)}-01`;
  const fromDay = today > `${month}-01` ? today : `${month}-01`;
  return fromDay < end ? { fromDay, days: nightsBetween(fromDay, end) } : null;
}

/** The month's days in weeks from Sunday (as the date field's calendar); null: a day of another month. */
export function monthWeeks(month: string): Array<Array<string | null>> {
  const first = `${month}-01`;
  const count = nightsBetween(first, `${addMonths(month, 1)}-01`);
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const cells = Array.from({ length: Math.ceil((lead + count) / 7) * 7 }, (_, index) => (index >= lead && index < lead + count ? addDays(first, index - lead) : null));
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** The rate plan a stay is priced at: the one chosen while it is sold for these nights, else the type's default, else the first. */
export const offeredPlan = <T extends { id: string; isDefault: boolean }>(plans: readonly T[], chosen: string): T | undefined => plans.find((plan) => plan.id === chosen) ?? plans.find((plan) => plan.isDefault) ?? plans[0];
