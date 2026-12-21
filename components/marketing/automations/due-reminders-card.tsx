"use client";

import { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Settings2 } from "@/components/icons/i/settings-2";
import Link from "@/components/language/link";
import { dashboardDayPresets, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localDateToDay } from "@/lib/dates/date-filter";
import type { DueReminderResults } from "@/lib/marketing/campaign-results";
import type { CustomerDueStep, DueStepTemplateEvent } from "@/lib/settings/sections/notifications";
import { cn } from "@/lib/utils";

interface DueRemindersAnswer {
  today: string;
  setup: {
    channels: { email: boolean; sms: boolean };
    steps: CustomerDueStep[];
    repeatDays: number;
    minAmount: number;
    followUpTask: boolean;
  };
  results: DueReminderResults;
}

// i18n-prefix: marketing.automations.dueReminder.
/**
 * Campaigns → Automatic → "Due reminders" (docs/CRM_PLAN.md P27): the due
 * reminders posify sends by itself, as Settings → Notifications sets them
 * (they stay set there; this card links to it), and what they came to in a
 * period: how many customers they reached, by step, and who paid within 7
 * days of one and how much (for whoever may read customers' dues).
 */
export function DueRemindersCard() {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  // The business's today, from the server once it answers; the browser's until then.
  const [today, setToday] = useState(() => localDateToDay(new Date()));
  const presets = useMemo<DayPreset[]>(() => dashboardDayPresets(today, tSafe), [today, tSafe]);
  const [period, setPeriod] = useState<DayRange>(() => {
    const last30 = dashboardDayPresets(localDateToDay(new Date()), tSafe).find((preset) => preset.id === "last30");
    return last30 ? { from: last30.from, to: last30.to } : { from: "", to: "" };
  });
  const [data, setData] = useState<DueRemindersAnswer | null>(null);
  const [answered, setAnswered] = useState<{ key: string; error: string | null } | null>(null);
  const fp = useCurrencyFormatter(data?.results.currency);

  const key = `${period.from}|${period.to}`;
  const loading = answered?.key !== key;
  const error = answered?.key === key ? answered.error : null;

  useEffect(() => {
    let live = true;
    apiClient
      .get<DueRemindersAnswer>("/api/marketing/automations/due-reminders", { query: { from: period.from, to: period.to } })
      .then((answer) => {
        if (!live) return;
        setData(answer);
        setToday(answer.today);
        setAnswered({ key, error: null });
      })
      .catch((caught: unknown) => {
        if (live) setAnswered({ key, error: describeApiError(caught, tSafe("marketing.automations.dueReminder.loadFailed", "The due reminders' results could not be loaded")) });
      });
    return () => {
      live = false;
    };
  }, [key, period.from, period.to, tSafe]);

  const words: Record<DueStepTemplateEvent, string> = {
    dueReminder: tSafe("marketing.automations.dueReminder.words.dueReminder", "Gentle"),
    dueReminderFirm: tSafe("marketing.automations.dueReminder.words.dueReminderFirm", "Firm"),
    dueReminderFinal: tSafe("marketing.automations.dueReminder.words.dueReminderFinal", "Final"),
  };
  const setup = data?.setup;
  const on = setup ? setup.channels.email || setup.channels.sms : false;
  const results = data?.results;
  const n = (value: number) => format.number(value);

  return (
    <Card data-testid="automation-due-reminders">
      <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
        <div className="flex min-w-0 gap-3">
          <span className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full">
            <HandCoins className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 space-y-1">
            <CardTitle className="text-base">{tSafe("marketing.automations.dueReminder.title", "Due reminders")}</CardTitle>
            <CardDescription>
              {tSafe(
                "marketing.automations.dueReminder.description",
                "A reminder to customers who are late paying what they owe, in steps from gentle to final. It goes about their own account, so it needs no agreement to offers.",
              )}
            </CardDescription>
          </div>
        </div>
        {setup ? (
          <span className={cn("shrink-0 text-sm font-medium", on ? "text-status-success-ink" : "text-muted-foreground")}>
            {on ? tSafe("marketing.automations.on", "On") : tSafe("marketing.automations.off", "Off")}
          </span>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-4">
        {setup ? (
          <ol className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="due-reminder-steps">
            {setup.steps.map((step, index) => (
              <li key={index}>
                {tSafe("marketing.automations.dueReminder.step", "Step {number}: {days} days late, {words}", {
                  number: index + 1,
                  days: step.afterDays,
                  words: words[step.templateEvent],
                })}
              </li>
            ))}
            <li>{tSafe("marketing.automations.dueReminder.repeat", "Again every {days} days", { days: setup.repeatDays })}</li>
            {setup.minAmount > 0 ? (
              <li>{tSafe("marketing.automations.dueReminder.minAmount", "Not under {amount}", { amount: fp(setup.minAmount) })}</li>
            ) : null}
            {setup.followUpTask ? <li>{tSafe("marketing.automations.dueReminder.followUp", "Then a follow-up task")}</li> : null}
          </ol>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, period)?.id}
            value={period}
            today={today}
            align="start"
            onSelectPreset={(preset) => setPeriod({ from: preset.from, to: preset.to })}
            onApplyRange={setPeriod}
            triggerClassName="h-9 text-sm sm:w-56"
          />
          {loading && data ? <Loader2 className="text-muted-foreground size-4 animate-spin" aria-hidden /> : null}
        </div>

        {error ? (
          <p className="text-status-danger-ink text-sm" role="alert">
            {error}
          </p>
        ) : results ? (
          <StatStrip data-testid="due-reminder-figures">
            <StatStripCell
              label={tSafe("marketing.automations.dueReminder.reached", "Customers reminded")}
              value={n(results.reached)}
              hint={tSafe("marketing.automations.dueReminder.byStep", "Gentle {gentle} · firm {firm} · final {final}", {
                gentle: n(results.byStep.dueReminder),
                firm: n(results.byStep.dueReminderFirm),
                final: n(results.byStep.dueReminderFinal),
              })}
              strong
            />
            {results.paid ? (
              <>
                <StatStripCell
                  label={tSafe("marketing.automations.dueReminder.paidCustomers", "Paid within {days} days", { days: results.days })}
                  value={n(results.paid.customers)}
                  hint={tSafe("marketing.automations.dueReminder.receipts", "{count, plural, one {# payment} other {# payments}}", {
                    count: results.paid.receipts,
                  })}
                  tone="sky"
                />
                <StatStripCell label={tSafe("marketing.automations.dueReminder.paidTotal", "Amount paid")} value={fp(results.paid.total)} />
              </>
            ) : null}
          </StatStrip>
        ) : (
          <StatStripSkeleton items={3} />
        )}
        {results?.paid ? (
          <p className="text-muted-foreground text-xs">
            {tSafe(
              "marketing.automations.dueReminder.honest",
              "Payments received within {days} days after a reminder, at your branches. They did not necessarily pay because of it.",
              { days: results.days },
            )}
            {results.paid.open ? ` ${tSafe("marketing.automations.dueReminder.open", "The last reminders' days are not over yet: these may still grow.")}` : ""}
          </p>
        ) : results ? (
          <p className="text-muted-foreground text-xs">
            {tSafe("marketing.automations.dueReminder.noDues", "Who paid is shown to those who may see customers' dues.")}
          </p>
        ) : null}
      </CardContent>

      <CardFooter className="border-t pt-4">
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings/notifications">
            <Settings2 className="size-4" aria-hidden />
            {tSafe("marketing.automations.dueReminder.settings", "Set them in Settings → Notifications")}
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}
