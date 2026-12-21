import { addDays, businessDay, businessMinuteOfDay, dayStart } from "@/lib/dates/business-time";
import type { MarketingSettings } from "@/lib/settings/sections/marketing";

/**
 * The limits every offer obeys (docs/CRM_PLAN.md P16, P18), as pure rules:
 * the engine (lib/marketing/campaign-send.ts), the one-customer send and the
 * campaign wizard's warnings read the same. Client-safe.
 *
 * - Quiet hours (P16a): no offer goes out from `start` to `end` on the
 *   business's clock; the same time twice means none. A window that crosses
 *   midnight (21:00–09:00) is the usual one.
 * - The opt-out line (P18): added under every offer text unless the text
 *   already holds it. Twilio stops a number that replies STOP by itself, so
 *   its default is the translation of "Reply STOP to opt out"; a plain HTTP
 *   gateway hears no reply, so the owner's own line is required there (P17).
 */

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/** Whether `now` falls inside the quiet hours, on the business's clock. */
export function inQuietHours(now: Date, timeZone: string, quiet: MarketingSettings["quietHours"]): boolean {
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return false;
  const minute = businessMinuteOfDay(now, timeZone);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** The instant the business's clock next reads `time` (today's if still ahead, else tomorrow's). */
export function nextClockTime(now: Date, timeZone: string, time: string): Date {
  const offset = minutesOf(time) * 60_000;
  const today = businessDay(now, timeZone);
  const todays = new Date(dayStart(today, timeZone).getTime() + offset);
  if (todays > now) return todays;
  return new Date(dayStart(addDays(today, 1), timeZone).getTime() + offset);
}

/**
 * When an offer due at `at` may go: `at` itself, or the end of the quiet
 * hours it falls in (P16a: a campaign scheduled at 22:00 starts at 09:00).
 */
export function firstSendableAt(at: Date, timeZone: string, quiet: MarketingSettings["quietHours"]): Date {
  return inQuietHours(at, timeZone, quiet) ? nextClockTime(at, timeZone, quiet.end) : at;
}

/**
 * When a campaign the daily SMS cap paused goes on (P16c): the next day, at
 * the end of the quiet hours (09:00 by default), else at its first minute.
 */
export function nextDayResumeAt(now: Date, timeZone: string, quiet: MarketingSettings["quietHours"]): Date {
  const tomorrow = dayStart(addDays(businessDay(now, timeZone), 1), timeZone);
  return quiet.start === quiet.end ? tomorrow : new Date(tomorrow.getTime() + minutesOf(quiet.end) * 60_000);
}

/** The first instant of the business day `now` falls in: the daily SMS cap counts from here. */
export function businessDayStart(now: Date, timeZone: string): Date {
  return dayStart(businessDay(now, timeZone), timeZone);
}

/** Who carries the texts: Twilio hears STOP replies; a plain HTTP gateway does not. */
export type SmsCarrier = "twilio" | "http" | null;

/**
 * The opt-out line under an offer text in `locale`: the owner's (in this
 * language, else the business's default), else the default line's
 * translation where the sender hears STOP (Twilio). Null: none can be added
 * (an HTTP gateway with no line written), so no offer text may go.
 */
export function smsOptOutLine(params: {
  marketing: Pick<MarketingSettings, "smsOptOutLine">;
  locale: string;
  defaultLocale: string;
  carrier: SmsCarrier;
  /** The default line's translation in `locale`. */
  defaultLine: string;
}): string | null {
  const own = params.marketing.smsOptOutLine[params.locale]?.trim() || params.marketing.smsOptOutLine[params.defaultLocale]?.trim();
  if (own) return own;
  return params.carrier === "twilio" ? params.defaultLine : null;
}

/** An offer text with its opt-out line under it, unless the text already holds it (P18). */
export function withOptOutLine(text: string, line: string): string {
  const body = text.trim();
  if (!line.trim()) return body;
  if (body.toLowerCase().includes(line.trim().toLowerCase())) return body;
  return `${body}\n${line.trim()}`;
}
