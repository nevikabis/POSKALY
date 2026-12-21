"use client";

import { useLocale, useTranslations } from "next-intl";
import {
  DateRangePicker,
  formatAppliedDateRange,
  rangeLengthDays,
  type AppliedDateRange,
} from "@/components/ui/date-range-picker";
import { cn } from "@/lib/utils";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  DASHBOARD_PERIODS,
  DASHBOARD_PERIOD_FALLBACK_LABELS,
  dashboardPeriodDays,
} from "@/lib/dates/dashboard-period";
import { dayToLocalDate, localDateToDay } from "@/lib/dates/date-filter";
import { reportFallback } from "@/lib/reports/report-text";

/**
 * The period picker of a screen whose period is a pair of days
 * ("YYYY-MM-DD"): its named periods in a list, and "Custom range" opening the
 * two-month calendar — the same popover as the lists' Date filter, so a
 * period is chosen the same way on every screen. Controlled: whether a choice
 * goes to the URL, a fetch or a toolbar is the caller's.
 */

/** Two days, both counted. Both empty is every date. */
export interface DayRange {
  from: string;
  to: string;
}

/** A named period, with the days it covers now. */
export interface DayPreset extends DayRange {
  id: string;
  label: string;
}

/**
 * The period control's own look (DESIGN 4.4, B11): a secondary pill 32 high, the same as the report toolbar's other chips, the period in Ink and its dates or the
 * comparison after it in Ink 3. A caller's `triggerClassName` wins over it.
 */
const PERIOD_PILL_TRIGGER =
  "h-8 rounded-button border-border-strong bg-card text-small font-medium shadow-e1 [@media(pointer:coarse)]:h-11 [&_.tabular-nums]:text-ink-3 [&_.tabular-nums]:font-normal";

/** A trigger the size of the form fields beside it (a toolbar of selects and inputs). */
export const PERIOD_FIELD_TRIGGER =
  "h-9 rounded-control border-control bg-card text-small font-normal shadow-e1 sm:w-full";

/**
 * The dashboard's periods — today, yesterday, the last 7 and 30 days, this
 * month and all time — as days counted back from `today`: the names and order
 * of the lists' Date filter.
 */
export function dashboardDayPresets(
  today: string,
  label: (key: string, fallback: string) => string,
): DayPreset[] {
  return DASHBOARD_PERIODS.map((key) => {
    const { from, to } = dashboardPeriodDays(key, today);
    return { id: key, label: label(`admin.dashboardPage.period.${key}`, DASHBOARD_PERIOD_FALLBACK_LABELS[key]), from, to };
  });
}

/** The named period these days are, for a screen that keeps only the days. */
export function presetOfDays(presets: readonly DayPreset[], range: DayRange): DayPreset | undefined {
  return presets.find((preset) => preset.from === range.from && preset.to === range.to);
}

export function PeriodPicker({
  presets,
  activePresetId,
  value,
  today,
  onSelectPreset,
  onApplyRange,
  align,
  triggerClassName,
  iconClassName,
  showDays = false,
  compareLabel,
}: {
  presets: readonly DayPreset[];
  /** The named period in force; none for a picked range. */
  activePresetId?: string;
  /** The days in force: a picked range's trigger reads them, and its calendar opens on them. */
  value: DayRange;
  /** The day now: the last one that can be picked. */
  today: string;
  onSelectPreset: (preset: DayPreset) => void;
  onApplyRange: (range: DayRange) => void;
  align?: "start" | "center" | "end";
  triggerClassName?: string;
  iconClassName?: string;
  /** A named period's trigger also spells out its days ("Today  Oct 19, 2026"); all time has none to spell. */
  showDays?: boolean;
  /** What the period is compared with, in words ("compared to Yesterday"): after the period, "Today · compared to Yesterday". */
  compareLabel?: string;
}) {
  const locale = useLocale();
  const label = useFallbackTranslator(useTranslations());
  const text = (key: string, values?: Record<string, string | number>) => label(key, reportFallback(key), values);
  const todayDate = dayToLocalDate(today);
  // An open period (all time) has no days to draw: its calendar opens on today.
  const calendarRange = (range: DayRange): AppliedDateRange =>
    range.from && range.to
      ? { from: dayToLocalDate(range.from), to: dayToLocalDate(range.to) }
      : { from: todayDate, to: todayDate };
  const active = presets.find((preset) => preset.id === activePresetId);
  // The server renders this too, and Node's ICU spaces the range's dash with
  // thin spaces where the browser's uses plain ones: one spelling for both, or
  // the page fails to hydrate.
  const days =
    showDays && active && value.from && value.to
      ? new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
          .formatRange(new Date(`${value.from}T00:00:00.000Z`), new Date(`${value.to}T00:00:00.000Z`))
          .replace(/[\u2009\u202f]/g, " ")
      : undefined;

  return (
    <DateRangePicker
      value={calendarRange(value)}
      locale={locale}
      align={align}
      // A named period says its name; only a picked one spells out its dates.
      triggerLabel={active?.label}
      triggerDetail={days && compareLabel ? `${days} · ${compareLabel}` : compareLabel ? `· ${compareLabel}` : days}
      collapseCalendar
      presets={presets.map((preset) => ({ id: preset.id, label: preset.label, range: calendarRange(preset) }))}
      presetsTitle={text("reports.ui.period")}
      customLabel={text("reports.ui.custom")}
      cancelLabel={label("common.cancel", "Cancel")}
      applyLabel={label("common.apply", "Apply")}
      summary={(draft) =>
        draft
          ? `${formatAppliedDateRange(draft, locale)} · ${text("reports.ui.days", { count: rangeLengthDays(draft) })}`
          : text("reports.ui.pickTwo")
      }
      activePresetId={active?.id}
      onSelectPreset={(picked) => {
        const preset = presets.find((candidate) => candidate.id === picked.id);
        if (preset) onSelectPreset(preset);
      }}
      onApply={(range) => onApplyRange({ from: localDateToDay(range.from), to: localDateToDay(range.to) })}
      triggerClassName={cn(PERIOD_PILL_TRIGGER, triggerClassName)}
      iconClassName={iconClassName}
      calendarProps={{ disabled: { after: todayDate } }}
    />
  );
}
