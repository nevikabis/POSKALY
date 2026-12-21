import { addDays, businessDay, businessMinuteOfDay, dayStart } from "@/lib/dates/business-time";

/**
 * RST16 (D-372, RG-21): table bookings as the back office's Reservations page and the till's floor draw them (the
 * bookings' routes, `module: "restaurant"`). Pure and client-safe: times are the business's (Settings → General's
 * timezone), as the server files them.
 */

/** A booking as GET /api/restaurant/bookings answers it (lib/restaurant/bookings.ts BookingView, dates as ISO strings). */
export interface Booking {
  id: string;
  locationId: string;
  tableId: string | null;
  tableName: string | null;
  name: string;
  phone: string | null;
  customerId: string | null;
  partySize: number;
  startsAt: string;
  durationMinutes: number;
  endsAt: string;
  status: "booked" | "seated" | "cancelled" | "no_show";
  note: string | null;
  tabId: string | null;
  createdBy: string | null;
  seatedAt: string | null;
  cancelledAt: string | null;
  noShowAt: string | null;
  deposit: { amount: number | string; status: "held" | "applied" | "kept" | "owed" | "refunded"; receiptId: string; saleId: string | null; settledAt: string | null } | null;
  createdAt: string;
  updatedAt: string;
}
export type BookingStatus = Booking["status"];

/**
 * The page of bookings shown at once: a branch books a few dozen tables a day; more is offered by "more". Kept
 * here (client-safe) because the Reservations page's client part asks for the next page with it too.
 */
export const BOOKINGS_PAGE = 200;

/** How soon a booking shows on its table's tile (DEC-10 / RG-21: "a booking within 60 minutes"). */
export const UPCOMING_MINUTES = 60;
/** A no-show is marked this long after the booked time at the earliest (the server's rule). */
export const NO_SHOW_AFTER_MINUTES = 15;
/** The Reservations page without a day shows today and this many days after. */
export const UPCOMING_DAYS = 7;

const MINUTE = 60_000;

/** "20:00": a time of day as the business reads it (24-hour, its own timezone). */
export function timeOfDay(instant: string | Date, timeZone: string): string {
  const minute = businessMinuteOfDay(new Date(instant), timeZone);
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** The tile's line: "20:00 · Rahim (4)". */
export function bookingLabel(booking: Pick<Booking, "startsAt" | "name" | "partySize">, timeZone: string): string {
  return `${timeOfDay(booking.startsAt, timeZone)} · ${booking.name} (${booking.partySize})`;
}

/**
 * The instant a day and a time of day ("2026-11-20", "20:00") stand for in the business's timezone; null for a
 * malformed time. A skipped hour (a DST change) moves forward.
 */
export function bookingInstant(day: string, time: string, timeZone: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  const wanted = hours * 60 + minutes;
  const guess = new Date(dayStart(day, timeZone).getTime() + wanted * MINUTE);
  // An offset change during the day moves the wall clock: correct by the difference once.
  const drift = businessDay(guess, timeZone) === day ? businessMinuteOfDay(guess, timeZone) - wanted : 0;
  return new Date(guess.getTime() - drift * MINUTE);
}

/** The business day and time of day a booking starts at, for its form. */
export function dayAndTimeOf(instant: string | Date, timeZone: string): { day: string; time: string } {
  const at = new Date(instant);
  return { day: businessDay(at, timeZone), time: timeOfDay(at, timeZone) };
}

/** The range a list reads: one day, or (no day) today and the days after. */
export function bookingRange(day: string | null, now: Date, timeZone: string): { from: Date; to: Date } {
  const first = day ?? businessDay(now, timeZone);
  return { from: dayStart(first, timeZone), to: dayStart(addDays(first, day ? 1 : UPCOMING_DAYS), timeZone) };
}

/** Today, the business's day `now` falls on: the till's "today's bookings". */
export function todayRange(now: Date, timeZone: string): { from: Date; to: Date } {
  return bookingRange(businessDay(now, timeZone), now, timeZone);
}

/** Bookings grouped by their business day, in time order. */
export function bookingsByDay(bookings: readonly Booking[], timeZone: string): Array<{ day: string; bookings: Booking[] }> {
  const days = new Map<string, Booking[]>();
  for (const booking of [...bookings].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const day = businessDay(new Date(booking.startsAt), timeZone);
    days.set(day, [...(days.get(day) ?? []), booking]);
  }
  return [...days.entries()].map(([day, list]) => ({ day, bookings: list }));
}

/** A booking still expected may be marked a no-show once 15 minutes past its time. */
export function mayMarkNoShow(booking: Pick<Booking, "status" | "startsAt">, now: number): boolean {
  return booking.status === "booked" && now >= Date.parse(booking.startsAt) + NO_SHOW_AFTER_MINUTES * MINUTE;
}

/**
 * The booking each table expects next: still booked, starting within the next hour, or already due and not over yet
 * (the guests are late but not a no-show). One per table, the soonest.
 */
export function upcomingByTable(bookings: readonly Booking[], now: number, withinMinutes: number = UPCOMING_MINUTES): Map<string, Booking> {
  const byTable = new Map<string, Booking>();
  for (const booking of bookings) {
    if (booking.status !== "booked" || !booking.tableId) continue;
    const starts = Date.parse(booking.startsAt);
    const ends = Date.parse(booking.endsAt);
    if (!Number.isFinite(starts) || starts > now + withinMinutes * MINUTE || ends <= now) continue;
    const held = byTable.get(booking.tableId);
    if (!held || Date.parse(held.startsAt) > starts) byTable.set(booking.tableId, booking);
  }
  return byTable;
}

/** Today's bookings still to come or at the tables (the till's list): booked or seated, in time order. */
export function liveBookings(bookings: readonly Booking[]): Booking[] {
  return bookings.filter((booking) => booking.status === "booked" || booking.status === "seated").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
