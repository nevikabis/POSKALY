"use client";


/** The shared loader (hooks/use-load.ts), named here for this folder's screens. */
export { useLoad, type Load } from "@/hooks/use-load";

/** A decimal string off the wire as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

export function formatDay(day: string | null, locale: string): string {
  if (!day) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

export function formatWhen(iso: string | null, locale: string, withTime = true): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(locale, withTime ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

export function formatBytes(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
