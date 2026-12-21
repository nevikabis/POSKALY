import { ApiClientError } from "@/lib/api/client";
import { bookingInstant, dayAndTimeOf, type Booking } from "./booking-view";

/**
 * RST16 (D-372): the booking form's draft (Restaurant → Reservations), its checks, and the bodies it sends. The
 * server checks again; the form says what is missing before a round trip. Pure and client-safe.
 */

export const BOOKING_FORM_LIMITS = { name: 80, phone: 30, note: 1000, partySize: { min: 1, max: 500 }, duration: { min: 15, max: 720, default: 90 } } as const;

/** The lengths offered for a booking, in minutes. */
export const BOOKING_DURATIONS = [60, 90, 120, 150, 180, 240] as const;

export interface BookingDraft {
  name: string;
  phone: string;
  partySize: number;
  /** The business's day, YYYY-MM-DD. */
  day: string;
  /** The time of day, HH:MM (24-hour). */
  time: string;
  durationMinutes: number;
  /** "" for no table yet. */
  tableId: string;
  note: string;
}

export type BookingProblem = "nameRequired" | "nameTooLong" | "partySize" | "time" | "duration" | "phoneTooLong";

/** A new booking for the day shown (19:00, two guests), or the booking's own. */
export function draftOfBooking(booking: Booking | null, day: string, timeZone: string): BookingDraft {
  if (!booking) return { name: "", phone: "", partySize: 2, day, time: "19:00", durationMinutes: BOOKING_FORM_LIMITS.duration.default, tableId: "", note: "" };
  const at = dayAndTimeOf(booking.startsAt, timeZone);
  return {
    name: booking.name,
    phone: booking.phone ?? "",
    partySize: booking.partySize,
    day: at.day,
    time: at.time,
    durationMinutes: booking.durationMinutes,
    tableId: booking.tableId ?? "",
    note: booking.note ?? "",
  };
}

export function bookingProblems(draft: BookingDraft, timeZone: string): Partial<Record<"name" | "phone" | "partySize" | "time" | "durationMinutes", BookingProblem>> {
  const problems: Partial<Record<"name" | "phone" | "partySize" | "time" | "durationMinutes", BookingProblem>> = {};
  const name = draft.name.trim();
  if (!name) problems.name = "nameRequired";
  else if (name.length > BOOKING_FORM_LIMITS.name) problems.name = "nameTooLong";
  if (draft.phone.trim().length > BOOKING_FORM_LIMITS.phone) problems.phone = "phoneTooLong";
  const { min, max } = BOOKING_FORM_LIMITS.partySize;
  if (!Number.isInteger(draft.partySize) || draft.partySize < min || draft.partySize > max) problems.partySize = "partySize";
  if (!bookingInstant(draft.day, draft.time, timeZone)) problems.time = "time";
  const duration = BOOKING_FORM_LIMITS.duration;
  if (!Number.isInteger(draft.durationMinutes) || draft.durationMinutes < duration.min || draft.durationMinutes > duration.max) problems.durationMinutes = "duration";
  return problems;
}

function fieldsOf(draft: BookingDraft, timeZone: string) {
  return {
    name: draft.name.trim(),
    phone: draft.phone.trim() || null,
    partySize: draft.partySize,
    startsAt: bookingInstant(draft.day, draft.time, timeZone)!.toISOString(),
    durationMinutes: draft.durationMinutes,
    tableId: draft.tableId || null,
    note: draft.note.trim() || null,
  };
}

export function createBookingBody(draft: BookingDraft, locationId: string, timeZone: string, allowOverlap = false) {
  return { locationId, ...fieldsOf(draft, timeZone), ...(allowOverlap ? { allowOverlap: true } : {}) };
}

export function updateBookingBody(draft: BookingDraft, timeZone: string, allowOverlap = false) {
  return { ...fieldsOf(draft, timeZone), ...(allowOverlap ? { allowOverlap: true } : {}) };
}

/**
 * D-817 (the 7 Dec restaurant QA, R7): the booking already holding the draft's table for part of its time, from the bookings
 * the page has (booked or seated, not the one being changed): the dialog warns while it is filled in, and Book asks to keep
 * both first. The server refuses the same clash (409) whatever the page had loaded.
 */
export function liveOverlapOf(
  draft: BookingDraft,
  timeZone: string,
  bookings: ReadonlyArray<{ id: string; name: string; tableId: string | null; startsAt: string; durationMinutes: number; status: string }>,
  exceptId: string | null,
): BookingOverlap | null {
  if (!draft.tableId) return null;
  const start = bookingInstant(draft.day, draft.time, timeZone);
  if (!start || !Number.isFinite(draft.durationMinutes)) return null;
  const from = start.getTime();
  const to = from + draft.durationMinutes * 60_000;
  const clash = bookings
    .filter((each) => each.id !== exceptId && each.tableId === draft.tableId && (each.status === "booked" || each.status === "seated"))
    .filter((each) => {
      const at = Date.parse(each.startsAt);
      return at < to && at + Number(each.durationMinutes) * 60_000 > from;
    })
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  return clash ? { bookingId: clash.id, name: clash.name, startsAt: clash.startsAt, durationMinutes: Number(clash.durationMinutes) } : null;
}

/** The booking a 409 says holds the table then, when that is what the refusal is. */
export interface BookingOverlap {
  bookingId: string;
  name: string;
  startsAt: string;
  durationMinutes: number;
}

export function overlapOf(error: unknown): BookingOverlap | null {
  if (!(error instanceof ApiClientError) || error.status !== 409) return null;
  const overlap = (error.details as { overlap?: unknown } | undefined)?.overlap;
  if (!overlap || typeof overlap !== "object") return null;
  const value = overlap as Partial<BookingOverlap>;
  return typeof value.name === "string" && typeof value.startsAt === "string" ? { bookingId: String(value.bookingId ?? ""), name: value.name, startsAt: value.startsAt, durationMinutes: Number(value.durationMinutes ?? 0) } : null;
}
