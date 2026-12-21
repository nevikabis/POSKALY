import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * CG3 W3-T4: time and words for the appointment screens. Instants are UTC strings; the screens show them on the branch's clock
 * (`zone`, IANA), as U5 asks. K1 `Scheduler` takes local "YYYY-MM-DDTHH:mm" strings and never touches zones, so these convert both ways.
 */

/** `say(key, english, values)`: the key `cg3Appointments.<area.name>` when the catalogue has it, else the English. */
export function useSay() {
  const say = useFallbackTranslator(useTranslations());
  // The same function on every render: screens list it in the dependencies of the effect that loads them.
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => say(`cg3Appointments.${key}`, fallback, values), [say]);
}
export type Say = ReturnType<typeof useSay>;

function parts(date: Date, zone: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date)) out[part.type] = part.value;
  return out;
}

/** "2026-12-02T10:30" on the zone's clock. */
export function toLocal(instant: string | Date, zone: string): string {
  const p = parts(typeof instant === "string" ? new Date(instant) : instant, zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour === "24" ? "00" : p.hour}:${p.minute}`;
}

export const dayOf = (instant: string | Date, zone: string) => toLocal(instant, zone).slice(0, 10);

/** The UTC instant of a local "YYYY-MM-DDTHH:mm" on the zone's clock (one correction for the offset is enough away from a gap). */
export function fromLocal(local: string, zone: string): string {
  const [datePart, timePart = "00:00"] = local.split("T");
  const [y, mo, d] = datePart!.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const asUtc = Date.UTC(y!, mo! - 1, d!, hh!, mm!);
  const offsetOf = (ms: number) => {
    const p = parts(new Date(ms), zone);
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour === "24" ? "0" : p.hour), Number(p.minute)) - ms;
  };
  const first = asUtc - offsetOf(asUtc);
  return new Date(asUtc - offsetOf(first)).toISOString();
}

export const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d! + n));
  return date.toISOString().slice(0, 10);
};

/** The branch's today, "YYYY-MM-DD". */
export const todayIn = (zone: string) => dayOf(new Date(), zone);

export function clockOf(instant: string, zone: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));
}
export function dayLabel(instant: string, zone: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(new Date(instant));
}
/** "Nov": the month of an instant in the business's zone, for the small date tile over the day number (E-C-6). */
export function monthLabel(instant: string, zone: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: zone, month: "short" }).format(new Date(instant));
}

export function dayLabelOfDay(day: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T00:00:00Z`));
}
export const whenLabel = (instant: string, zone: string, locale?: string) => `${dayLabel(instant, zone, locale)} · ${clockOf(instant, zone, locale)}`;
export const rangeLabel = (startsAt: string, endsAt: string, zone: string, locale?: string) => `${dayLabel(startsAt, zone, locale)} · ${clockOf(startsAt, zone, locale)}–${clockOf(endsAt, zone, locale)}`;

/** "45 min", "1 h 30 min". */
export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export const num = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** "in 2 h", "in 3 days", "5 min ago", for the lists' second line. */
export function relative(instant: string, now = Date.now()): string {
  const minutes = Math.round((new Date(instant).getTime() - now) / 60_000);
  const abs = Math.abs(minutes);
  const unit = abs < 60 ? `${abs} min` : abs < 48 * 60 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} days`;
  return minutes >= 0 ? `in ${unit}` : `${unit} ago`;
}

/** The zone a page was given by its server (the business's clock), else the browser's. */
export const zoneOrLocal = (zone: string | null | undefined) => zone || (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC");

export const TIME_GROUPS = ["morning", "afternoon", "evening"] as const;
