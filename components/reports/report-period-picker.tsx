"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRouter, usePathname } from "@/hooks/use-locale-navigation";
import { PeriodPicker, type DayPreset } from "@/components/common/period-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { FiscalYearStart } from "@/lib/accounting/statements/statement-period";
import { REPORT_PRESETS, reportPresetPeriod, type ReportPreset } from "@/lib/reports/report-period";
import { reportFallback } from "@/lib/reports/report-text";

/**
 * The period of a report or of the dashboard, held in the URL (main-app's
 * dashboard period picker, on business days).
 *
 * A named period is stored as its key (`?period=last_7_days`), so a link
 * keeps meaning "the last 7 days" tomorrow; picked days as `from`/`to`.
 * The presets' days come from the business's today and fiscal year start,
 * handed down by the server, never from the browser's clock or timezone —
 * the picker paints the same days the report reads. Changing it is a
 * navigation: the page stays a server component and re-runs its query.
 */
export function ReportPeriodPicker({
  period,
  from,
  to,
  today,
  fiscalYearStart,
  defaultPeriod,
  presets = REPORT_PRESETS,
}: {
  /** The resolved key: a preset, or "custom". */
  period: string;
  /** The resolved first and last business day. */
  from: string;
  to: string;
  /** The business day now. */
  today: string;
  fiscalYearStart: FiscalYearStart;
  /** What the page opens on with no `period`, so choosing it needs no parameter. */
  defaultPeriod: ReportPreset;
  presets?: readonly ReportPreset[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const label = useFallbackTranslator(useTranslations());

  const setParams = (next: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(next)) {
      if (!value) params.delete(key);
      else params.set(key, value);
    }
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  };

  const choices: DayPreset[] = presets.map((key) => {
    const resolved = reportPresetPeriod(key, today, fiscalYearStart);
    const labelKey = `reports.presets.${key}`;
    return { id: key, label: label(labelKey, reportFallback(labelKey)), from: resolved.from, to: resolved.to };
  });

  return (
    <PeriodPicker
      presets={choices}
      activePresetId={period}
      value={{ from, to }}
      today={today}
      onSelectPreset={(preset) => setParams({ period: preset.id === defaultPeriod ? null : preset.id, from: null, to: null })}
      onApplyRange={(range) => setParams({ period: null, from: range.from, to: range.to })}
      triggerClassName="h-9 rounded-control bg-card px-3.5 text-body font-semibold"
      iconClassName="size-4"
    />
  );
}
