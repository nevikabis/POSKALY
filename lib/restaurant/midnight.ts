/**
 * Whether an instant is exactly midnight on a clock in `timeZone` (00:00, to the minute). A service day that ends at midnight
 * ends there, so a screen can say "midnight" instead of "12:00 AM", which reads as earlier than the time it started. A time
 * zone the runtime does not know, or a date that is not one, is not midnight. Pure.
 */
export function isMidnightIn(instant: string | number | Date, timeZone: string): boolean {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return false;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone }).formatToParts(date);
    const part = (type: "hour" | "minute") => Number(parts.find((entry) => entry.type === type)?.value);
    return part("hour") === 0 && part("minute") === 0;
  } catch {
    return false;
  }
}
