"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { DAY_PATTERN } from "@/lib/dates/business-time";
import { isLabourWarningKind, LABOUR_WARNING_FALLBACK } from "@/lib/hr/labour-rules";

/**
 * The words of a labour-law reminder (P35, lib/hr/labour-rules.ts) wherever
 * one shows: the roster's check, a timesheet and a pay run each hand a
 * `labour_*` kind here before their own words. Days in the reader's language,
 * hours in their digits, the wage in the business's currency.
 *
 * Returns null for any other kind, so the caller words it as before.
 */
export function useLabourWarningText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const locale = useLocale();
  return useCallback(
    (warning: { kind: string; params?: Record<string, string | number> }): string | null => {
      if (!isLabourWarningKind(warning.kind)) return null;
      const tag = `${locale}-u-nu-latn`;
      const number = new Intl.NumberFormat(tag, { maximumFractionDigits: 2 });
      const dayFormat = new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
      const long = (day: string) => dayFormat.format(new Date(`${day}T00:00:00.000Z`));
      const params = Object.fromEntries(
        Object.entries(warning.params ?? {}).map(([name, value]) => {
          if (name === "rate" || name === "minimum") return [name, typeof value === "number" ? money(value) : value];
          if (typeof value === "number") return [name, number.format(value)];
          return [name, DAY_PATTERN.test(value) ? long(value) : value];
        }),
      );
      // i18n-prefix: hr.rules.warnings.
      return tSafe(`hr.rules.warnings.${warning.kind}`, LABOUR_WARNING_FALLBACK[warning.kind], params);
    },
    [tSafe, money, locale],
  );
}
