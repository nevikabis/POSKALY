import { addDays, daysBetween } from "../hotel-access";

/**
 * BT H1 Hotel (D-781): a stay's nights and the choice of rooms for them, pure (no database), so the booking, the amendment,
 * the availability search and the calendar all agree, and the unit tests read them without PostgreSQL.
 *
 * A night is named by its date: a stay arriving on the 12th and leaving on the 14th has the nights of the 12th and 13th.
 */

/** Every night from arrival up to (not including) departure. */
export function nightsOf(arrival: string, departure: string): string[] {
  const count = daysBetween(arrival, departure);
  return Array.from({ length: Math.max(0, count) }, (_, index) => addDays(arrival, index));
}

/** ISO weekday of a day: 1 Monday … 7 Sunday. */
export function isoWeekday(day: string): number {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function isWeekendNight(night: string, weekendNights: readonly number[]): boolean {
  return weekendNights.includes(isoWeekday(night));
}

/** Out of order on a night: from its first night (or now) until the day it is back (or until set back). */
export function outOfOrderOn(room: { outOfOrder: boolean; outOfOrderFrom: string | null; outOfOrderUntil: string | null }, night: string): boolean {
  if (!room.outOfOrder) return false;
  if (room.outOfOrderFrom && night < room.outOfOrderFrom) return false;
  if (room.outOfOrderUntil && night >= room.outOfOrderUntil) return false;
  return true;
}

/** A room the picker may use: its id, its type, its order on the calendar, and its out-of-order window. */
export interface PickRoom {
  id: string;
  roomTypeId: string;
  outOfOrder: boolean;
  outOfOrderFrom: string | null;
  outOfOrderUntil: string | null;
}

/** The nights already taken, by room. */
export type TakenNights = Map<string, Set<string>>;

export function isFree(room: PickRoom, night: string, taken: TakenNights): boolean {
  return !outOfOrderOn(room, night) && !(taken.get(room.id)?.has(night) ?? false);
}

/** The nights a room is free on, out of these. */
export function freeAllNights(room: PickRoom, nights: readonly string[], taken: TakenNights): boolean {
  return nights.every((night) => isFree(room, night, taken));
}

/**
 * Rooms of a type for each night of a stay booked by type: one room free on every night when there is one (the preferred
 * room first, then the calendar's order), otherwise night by night, keeping the previous night's room where it is free,
 * so the desk moves the fewest guests when it assigns. Null when some night has no free room; the first such night is
 * `short`.
 */
export function pickRoomsForNights(
  rooms: readonly PickRoom[],
  nights: readonly string[],
  taken: TakenNights,
  prefer: string | null = null,
): { byNight: Map<string, string>; short: null } | { byNight: null; short: string } {
  const ordered = prefer ? [...rooms.filter((room) => room.id === prefer), ...rooms.filter((room) => room.id !== prefer)] : [...rooms];
  const whole = ordered.find((room) => freeAllNights(room, nights, taken));
  if (whole) return { byNight: new Map(nights.map((night) => [night, whole.id])), short: null };
  const byNight = new Map<string, string>();
  let previous: string | null = prefer;
  for (const night of nights) {
    const keep = previous ? ordered.find((room) => room.id === previous && isFree(room, night, taken)) : undefined;
    const room = keep ?? ordered.find((candidate) => isFree(candidate, night, taken));
    if (!room) return { byNight: null, short: night };
    byNight.set(night, room.id);
    previous = room.id;
  }
  return { byNight, short: null };
}

/** How many rooms of a set are free on each night, and the fewest over the stay. */
export function freeCounts(rooms: readonly PickRoom[], nights: readonly string[], taken: TakenNights): { perNight: Array<{ night: string; free: number }>; fewest: number } {
  const perNight = nights.map((night) => ({ night, free: rooms.filter((room) => isFree(room, night, taken)).length }));
  return { perNight, fewest: perNight.length ? Math.min(...perNight.map((entry) => entry.free)) : 0 };
}

/** Marks a room's nights taken (the picker's next line sees them). */
export function take(taken: TakenNights, roomId: string, nights: Iterable<string>): void {
  const set = taken.get(roomId) ?? new Set<string>();
  for (const night of nights) set.add(night);
  taken.set(roomId, set);
}

/** What an amendment does to a stay's nights: those kept, those released and those added. */
export function nightChanges(current: readonly string[], next: readonly string[]): { kept: string[]; released: string[]; added: string[] } {
  const now = new Set(current);
  const then = new Set(next);
  return {
    kept: next.filter((night) => now.has(night)),
    released: current.filter((night) => !then.has(night)),
    added: next.filter((night) => !now.has(night)),
  };
}

/** Whether a line's people fit a room: adults within its adults (an extra bed takes one more), everyone within its beds. */
export function occupancyProblem(
  people: { adults: number; children: number; extraBeds: number },
  room: { maxAdults: number; maxChildren: number; maxExtraBeds: number },
): string | null {
  if (people.extraBeds > room.maxExtraBeds) return room.maxExtraBeds === 0 ? "This room takes no extra bed" : `At most ${room.maxExtraBeds} extra beds`;
  if (people.adults > room.maxAdults + people.extraBeds) return `At most ${room.maxAdults} adults${room.maxExtraBeds ? " (one more for each extra bed)" : ""}`;
  if (people.adults + people.children > room.maxAdults + room.maxChildren + people.extraBeds) return `At most ${room.maxAdults + room.maxChildren} people${room.maxExtraBeds ? " without extra beds" : ""}`;
  return null;
}
