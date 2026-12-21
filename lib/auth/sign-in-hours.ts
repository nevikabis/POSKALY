import * as z from "zod";
import { addDays, businessDay, businessMinuteOfDay, dayStart, resolveTimeZone } from "@/lib/dates/business-time";

/**
 * Sign-in hours per role (roles review #12): the weekly times its holders may
 * be signed in, on the clock of the business (Settings → General → Time zone;
 * branches have no zone of their own). Outside them a sign-in is refused and
 * an open session ends on its next request (lib/auth/access-gates.ts). The
 * Owner is never limited.
 *
 * A window belongs to the day it starts on. One that ends at or before its
 * start runs past midnight: Friday 22:00–06:00 is Friday night into Saturday
 * morning. "24:00" is the end of the day.
 *
 * Pure and client-safe (Intl only): the role card previews with the same rules
 * the server applies.
 */

/** 0 is Sunday, as `Date#getUTCDay`. */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface SignInWindow {
  day: Weekday;
  /** "HH:MM", 00:00–23:59. */
  from: string;
  /** "HH:MM", 00:01–24:00; at or before `from` runs into the next day. */
  to: string;
}

export interface SignInHours {
  enabled: boolean;
  windows: SignInWindow[];
}

export const NO_SIGN_IN_HOURS: SignInHours = { enabled: false, windows: [] };

/** Most windows a role keeps: a few per day. */
export const MAX_SIGN_IN_WINDOWS = 28;

/** Longest one-time extension a manager grants, in minutes (12 hours). */
export const MAX_SIGN_IN_EXTENSION_MINUTES = 12 * 60;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const END_TIME = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours! * 60 + minutes!;
}

export const SignInWindowSchema = z
  .object({
    day: z.number().int().min(0).max(6),
    from: z.string().regex(TIME, "Use a time like 09:00"),
    to: z.string().regex(END_TIME, "Use a time like 18:00"),
  })
  .refine((window) => window.from !== window.to, {
    message: "A window has to start and end at different times",
    path: ["to"],
  });

export const SignInHoursSchema = z
  .object({
    enabled: z.boolean(),
    windows: z.array(SignInWindowSchema).max(MAX_SIGN_IN_WINDOWS),
  })
  .refine((hours) => !hours.enabled || hours.windows.length > 0, {
    message: "Pick at least one day, or turn sign-in hours off",
    path: ["windows"],
  });

/** What a stored value stands for: anything malformed is no limit, never a lock-out. */
export function normalizeSignInHours(value: unknown): SignInHours {
  const parsed = SignInHoursSchema.safeParse(value);
  if (!parsed.success) return { ...NO_SIGN_IN_HOURS };
  return {
    enabled: parsed.data.enabled,
    windows: [...parsed.data.windows]
      .map((window) => ({ day: window.day as Weekday, from: window.from, to: window.to }))
      .sort((a, b) => a.day - b.day || minutesOf(a.from) - minutesOf(b.from)),
  };
}

/** Whether a window runs past midnight into the next day. */
export function isOvernight(window: Pick<SignInWindow, "from" | "to">): boolean {
  return minutesOf(window.to) <= minutesOf(window.from);
}

/** The weekday and minute of the day an instant falls on, on the zone's clock. */
export function zonedWeekMinute(now: Date, timeZone: string): { day: Weekday; minute: number; date: string } {
  const zone = resolveTimeZone(timeZone);
  const date = businessDay(now, zone);
  const [y, m, d] = date.split("-").map(Number);
  return {
    day: new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() as Weekday,
    minute: businessMinuteOfDay(now, zone),
    date,
  };
}

/** Whether `now` falls inside one of the windows. With the hours off, always. */
export function isWithinSignInHours(hours: SignInHours, now: Date, timeZone: string): boolean {
  if (!hours.enabled) return true;
  const { day, minute } = zonedWeekMinute(now, timeZone);
  const yesterday = ((day + 6) % 7) as Weekday;
  return hours.windows.some((window) => {
    const start = minutesOf(window.from);
    const end = minutesOf(window.to);
    if (!isOvernight(window)) return window.day === day && minute >= start && minute < end;
    // Overnight: the evening part on its own day, the morning part on the next.
    return (window.day === day && minute >= start) || (window.day === yesterday && minute < end);
  });
}

/** The instant a wall-clock minute of a business day stands for, DST included. */
export function wallClockInstant(date: string, minute: number, timeZone: string): Date {
  const guess = new Date(dayStart(date, timeZone).getTime() + minute * 60_000);
  // Across a DST change the day is 23 or 25 hours long: move by what the clock says.
  const drift = minute - businessMinuteOfDay(guess, timeZone);
  return drift === 0 ? guess : new Date(guess.getTime() + drift * 60_000);
}

/**
 * When the next window opens after `now`: for the refusal's "you can sign in
 * from …". Null with the hours off or no window at all.
 */
export function nextSignInOpening(hours: SignInHours, now: Date, timeZone: string): Date | null {
  if (!hours.enabled || hours.windows.length === 0) return null;
  const zone = resolveTimeZone(timeZone);
  const today = zonedWeekMinute(now, zone).date;
  let best: Date | null = null;
  for (let offset = 0; offset <= 7; offset += 1) {
    const date = addDays(today, offset);
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
    for (const window of hours.windows) {
      if (window.day !== weekday) continue;
      const opens = wallClockInstant(date, minutesOf(window.from), zone);
      if (opens.getTime() > now.getTime() && (!best || opens.getTime() < best.getTime())) best = opens;
    }
    if (best) return best;
  }
  return best;
}
