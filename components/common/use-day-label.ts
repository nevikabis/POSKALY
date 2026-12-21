"use client";

import { useMemo } from "react";
import { useLocale } from "next-intl";

/** A catering day (`2026-12-01`) as people write it ("Dec 1, 2026") in the shop's language; a value that is no day stays as it is. */
export function useDayLabel(): (day: string) => string {
  const locale = useLocale();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
    return (day: string) => {
      const date = new Date(`${day.slice(0, 10)}T00:00:00`);
      return Number.isNaN(date.getTime()) ? day : format.format(date);
    };
  }, [locale]);
}
