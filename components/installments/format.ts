import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** CG3 W3-T2: small formatters and the translator the installment screens share. Days are "YYYY-MM-DD" (the shop's calendar day); instants are ISO strings. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** `say(key, english, values)`: the catalogue key `cg3In.<key>` when it has one, else the English. */
export function useSay() {
  const tSafe = useFallbackTranslator(useTranslations());
  // The same function on every render: screens list it in the dependencies of the effect that loads them.
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => tSafe(`cg3In.${key}`, fallback, values), [tSafe]);
}
export type Say = ReturnType<typeof useSay>;

export const todayText = (): string => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const asDate = (day: string) => new Date(day.length <= 10 ? `${day}T00:00:00` : day);

export function formatDay(day: string | null | undefined, locale: string, withYear = false): string {
  if (!day) return "";
  const date = asDate(day);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) }).format(date);
}

export function formatDayTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

/** Whole days from today to a day (negative = past). */
export function daysFromToday(day: string, today = todayText()): number {
  return Math.round((asDate(day).getTime() - asDate(today).getTime()) / 86_400_000);
}

/** "in 5 days", "today", or "12 days late" (the second is the danger ink one). */
export function dueNote(say: Say, day: string | null | undefined, daysLate: number): { text: string; late: boolean } | null {
  if (!day) return null;
  if (daysLate > 0) return { text: say("dueNote.late", "{n} days late", { n: daysLate }), late: true };
  const away = daysFromToday(day);
  if (away <= 0) return { text: say("dueNote.today", "today"), late: false };
  return { text: say("dueNote.in", "in {n} days", { n: away }), late: false };
}

export function frequencyWord(say: Say, frequency: string, count?: number): string {
  const word = frequency === "daily" ? say("freq.daily", "daily") : frequency === "weekly" ? say("freq.weekly", "weekly") : say("freq.monthly", "monthly");
  return count !== undefined ? `${count} × ${word}` : word;
}

/** A File made from a signature pad's PNG data URL, for `uploadFile`. */
export async function pngFile(dataUrl: string, name: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: "image/png" });
}

export const newDay = (days: number, from = todayText()): string => {
  const date = asDate(from);
  date.setDate(date.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
