"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** What the subtitle says the numbers below cover, per dashboard period. */
const SUBTITLE_FALLBACK: Record<string, string> = {
  today: "Here's what's happening in your business today.",
  yesterday: "Here's what happened in your business yesterday.",
  week: "Here's what's happening in your business over the last 7 days.",
  month: "Here's what's happening in your business this month.",
  all: "Here's how your business has done all time.",
  custom: "Here's what happened in your business from {from} to {to}.",
};

/** "2026-08-27" → "27 Aug 2026", read as the UTC day the dashboard resolved. */
function formatDay(day: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00.000Z`));
}

type GreetingKey = "goodMorning" | "goodAfternoon" | "goodEvening";

// i18n-keys: admin.dashboardPage.goodMorning, admin.dashboardPage.goodAfternoon, admin.dashboardPage.goodEvening
const GREETING_KEYS: Record<GreetingKey, string> = {
  goodMorning: "admin.dashboardPage.goodMorning",
  goodAfternoon: "admin.dashboardPage.goodAfternoon",
  goodEvening: "admin.dashboardPage.goodEvening",
};

function resolveGreetingKey(): GreetingKey {
  const hour = new Date().getHours();
  if (hour < 12) return "goodMorning";
  if (hour < 18) return "goodAfternoon";
  return "goodEvening";
}

/**
 * Personalized greeting shown at the top of the dashboard, with room beside
 * it for the period picker and the page's own actions. Kept in its own module
 * so the loading skeleton can reuse it without pulling in the chart-heavy
 * dashboard content bundle.
 */
export function DashboardHeader({
  userName,
  filter,
  actions,
  period,
  today,
  subtitle: subtitleOverride,
  status,
}: {
  userName?: string;
  /** The business day ("YYYY-MM-DD"), written out above the greeting. */
  today?: string;
  /** Worded by the page instead of the period's line (the till view's, cashier dashboard audit G2). */
  subtitle?: string;
  /** The period picker, rendered before the actions. */
  filter?: React.ReactNode;
  /** The page's own buttons, after the picker. */
  actions?: React.ReactNode;
  /** Beside the subtitle: the overview's "Live · Updated 12:50" (admin dashboard v2, D3). */
  status?: React.ReactNode;
  /**
   * The dashboard's selected period, so the subtitle names it instead of
   * always saying "today". `from`/`to` are "YYYY-MM-DD", used for "custom".
   */
  period?: { key: string; from: string; to: string };
}) {
  const t = useTranslations();
  const label = useFallbackTranslator(t);
  const locale = useLocale();
  const periodKey = period?.key ?? "today";
  const subtitle = subtitleOverride
    ? subtitleOverride
    : periodKey === "custom" && period?.from && period.to
      ? label("admin.dashboardPage.subtitleFor.custom", SUBTITLE_FALLBACK.custom, {
          from: formatDay(period.from, locale),
          to: formatDay(period.to, locale),
        })
      : periodKey === "today" || !SUBTITLE_FALLBACK[periodKey]
        ? t("admin.dashboardPage.subtitle")
        : label(
            `admin.dashboardPage.subtitleFor.${periodKey}`,
            SUBTITLE_FALLBACK[periodKey],
          );

  const [greetingKey, setGreetingKey] = React.useState<GreetingKey>(
    resolveGreetingKey,
  );

  React.useEffect(() => {
    const update = () => setGreetingKey(resolveGreetingKey());
    update();
    const interval = setInterval(update, 60_000);
    return () => clearInterval(interval);
  }, []);

  const displayName =
    userName?.trim() || t("common.guest");

  const dateLine = today
    ? new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${today}T00:00:00.000Z`),
      )
    : null;

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0 lg:shrink">
        {dateLine ? (
          <p className="text-caption text-ink-3 font-medium tracking-wider uppercase" data-testid="dashboard-date">
            {dateLine}
          </p>
        ) : null}
        {/* The greeting follows the reader's clock, which the server cannot know. */}
        <h1 className="text-title-1 text-ink mt-1" suppressHydrationWarning>
          {t(GREETING_KEYS[greetingKey], {
            name: displayName,
            defaultMessage:
              greetingKey === "goodMorning"
                ? `Good morning, ${displayName}`
                : greetingKey === "goodAfternoon"
                  ? `Good afternoon, ${displayName}`
                  : `Good evening, ${displayName}`,
          })}
        </h1>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-small text-ink-2">{subtitle}</p>
          {status}
        </div>
      </div>
      <div className="flex w-full flex-wrap items-stretch gap-2 lg:w-auto lg:max-w-2/3 lg:justify-end">
        {filter ? <div className="w-full sm:w-auto sm:flex-1 lg:flex-none">{filter}</div> : null}
        {actions}
      </div>
    </div>
  );
}
