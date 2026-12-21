"use client";

import { useShell } from "@/components/shell/shell-provider";
import { businessDay } from "@/lib/dates/business-time";

/** The device's own day, for a page outside the shell. */
function deviceDay(now: Date): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * The shop's day (`YYYY-MM-DD`) by the shop's time zone, as the server counts it, whatever zone the viewer's device is in (D-821).
 * `new Date().toISOString()` is London's day: yesterday until 03:00 in Addis Ababa. Outside the shell (a test, a page before
 * sign-in) it is the device's day.
 *
 * `const today = useShopToday(); const [day, setDay] = useState(today)`
 */
export function useShopToday(): string {
  const timeZone = useShell()?.timezone;
  return timeZone ? businessDay(new Date(), timeZone) : deviceDay(new Date());
}
