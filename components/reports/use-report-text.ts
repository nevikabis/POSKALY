"use client";

import { useCallback, useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { swapWord } from "@/lib/reports/hotel-report-words";
import { reportFallback, type ReportTranslate } from "@/lib/reports/report-text";

/**
 * The reports' words in the reader's language, English from report-text.ts where a locale lacks one. Posmic D-847: `words`
 * swaps a key for a business type's own (a hotel's, lib/reports/hotel-report-words.ts).
 */
export function useReportText(words?: Readonly<Record<string, string>>): { t: ReportTranslate; locale: string } {
  const translations = useTranslations();
  const label = useFallbackTranslator(translations);
  const locale = useLocale();
  const t = useCallback<ReportTranslate>(
    (key, values) => {
      const read = swapWord(key, words, (name) => translations.has(name as never) || reportFallback(name) !== name);
      return label(read, reportFallback(read), values);
    },
    [label, translations, words],
  );
  return useMemo(() => ({ t, locale }), [t, locale]);
}
