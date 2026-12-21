/**
 * Days and months in the business's own timezone (`settings.general.timezone`,
 * PLAN §3.4).
 *
 * A journal is dated by the instant its event happened, and filed under the
 * calendar day that instant falls on where the business is: a sale rung up at
 * 00:30 in Dhaka on the 1st belongs to the 1st, although it is still the 31st
 * in UTC. Fiscal periods, the trial balance's "as of" and every report bucket
 * read these days, so a month boundary does not move with the server's zone.
 *
 * Runtime-free and pure (Intl only): the screens format with the same rules
 * the server files with.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Whether Intl knows the zone; an unknown one would throw on first use. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The zone to use: the setting when Intl knows it, else UTC. */
export function resolveTimeZone(timeZone: unknown): string {
  return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour === 24 ? 0 : parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
}

/** Minutes the zone is ahead of UTC at that instant. */
function offsetMinutes(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const whole = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - whole) / 60_000);
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** "2026-10-12": the business day an instant falls on. */
export function businessDay(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** N1: minutes since midnight on the business's clock (the notification checks' "after 8:00"). */
export function businessMinuteOfDay(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

/** "2026-10": the business month an instant falls in. */
export function businessMonth(date: Date, timeZone: string): string {
  return businessDay(date, timeZone).slice(0, 7);
}

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A real calendar day: "2026-02-31" is not one. */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m! - 1 && date.getUTCDate() === d;
}

export function isMonth(value: unknown): value is string {
  return typeof value === "string" && MONTH_PATTERN.test(value);
}

/**
 * The instant a wall-clock time in the zone stands for. Around a DST change
 * a skipped time resolves forward and a repeated one to its first instant —
 * midnight, the only time asked for here, is never ambiguous in practice.
 */
function zonedToInstant(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const first = guess - offsetMinutes(new Date(guess), timeZone) * 60_000;
  const second = guess - offsetMinutes(new Date(first), timeZone) * 60_000;
  return new Date(second);
}

/** The first instant of a business day. */
export function dayStart(day: string, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return zonedToInstant(y!, m!, d!, timeZone);
}

/** The last instant of a business day (the next day's start less 1 ms). */
export function dayEnd(day: string, timeZone: string): Date {
  return new Date(dayStart(addDays(day, 1), timeZone).getTime() - 1);
}

/** "2026-10-12" moved by whole calendar days. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * When something given at `now` and good for `days` calendar days lapses: the
 * end of the business day `days` after the one `now` falls on. Credit given
 * at 21:00 in Dhaka on the 19th for 30 days is good through 23:59:59.999 on
 * November 18th there, whatever hour it was given at and whichever side of a
 * DST change the days run across. `days` is a whole number from 1.
 */
export function expiryAfterDays(now: Date, days: number, timeZone: string): Date {
  return dayEnd(addDays(businessDay(now, timeZone), days), timeZone);
}

/** "2026-10" moved by whole months. */
export function addMonths(month: string, months: number): string {
  const [y, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1 + months, 1));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}`;
}

/** First and last business day of a month. */
export function monthDays(month: string): { first: string; last: string } {
  return { first: `${month}-01`, last: addDays(`${addMonths(month, 1)}-01`, -1) };
}

/** First and last instant of a business month, inclusive. */
export function monthBounds(month: string, timeZone: string): { from: Date; to: Date } {
  return {
    from: dayStart(`${month}-01`, timeZone),
    to: new Date(dayStart(`${addMonths(month, 1)}-01`, timeZone).getTime() - 1),
  };
}
