"use client";

import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardChartSpan, type ChartSpanChoice } from "@/components/dashboard/dashboard-chart-span";
import { SalesChartIcon } from "@/components/dashboard/overview-icons";
import { CHANNEL_SWATCH, PREVIOUS_SWATCH } from "@/components/dashboard/sales-overview-colors";
import { WidgetEmpty } from "@/components/dashboard/widget-frame";
import { SLOT_MINUTES } from "@/lib/dashboard/overview-shape";
import { formatCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";
import type { OverviewRow, OverviewChannel } from "@/components/dashboard/sales-overview-bars";

/** Recharts only in the browser, as the overview's other charts load it. */
const SalesOverviewBars = dynamic(() => import("@/components/dashboard/sales-overview-bars").then((module) => module.SalesOverviewBars), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full" />,
});

export interface SalesOverviewData {
  bucket: "slot" | "day" | "month";
  points: Array<{ key: string; net: number; till: number; previous: number | null; previousTill: number | null }>;
  /** The slot today has reached (ten minutes each); null for any other period. */
  nowSlot: number | null;
}

/** Every word the card shows, read on the server. */
export interface SalesOverviewWords {
  title: string;
  subtitle: string;
  /** After the total: "/ Sales". */
  sales: string;
  channel: Record<OverviewChannel, string>;
  channelLabel: string;
  /** The comparison window's name ("Last Tuesday"); empty for all time. */
  previous: string;
  now: string;
  notYet: string;
  column: string;
  empty: string;
}

/** The two channels the legend shows and hides; with both shown the chart is all of them. */
const LEGEND: Array<Exclude<OverviewChannel, "all">> = ["till", "office"];

function valueOf(point: { net: number; till: number }, channel: OverviewChannel): number {
  return channel === "all" ? point.net : channel === "till" ? point.till : point.net - point.till;
}

function previousOf(point: { previous: number | null; previousTill: number | null }, channel: OverviewChannel): number | null {
  if (point.previous === null) return null;
  return channel === "all" ? point.previous : channel === "till" ? (point.previousTill ?? 0) : point.previous - (point.previousTill ?? 0);
}

/**
 * The sales overview (dashboard v4, 2026-10-20, after the Figma design),
 * drawn straight on the page, without a card: its title, the total in the
 * middle, the legend and the chart's own period. Every bucket has two bars,
 * one over the other: the comparison window's in grey behind, the period's
 * own in front, its till sales near black and the back office's blue on
 * top — every ten minutes of the whole day for one day (each hour named),
 * else every day (or month). Today's bars
 * stop at now; last week's go on, grey, to midnight. The legend shows or
 * hides the till and the back office, one of them always shown; a screen
 * reader reads the same figures as a table.
 */
export function SalesOverviewCard({
  data,
  words,
  currency,
  locale,
  span,
}: {
  data: SalesOverviewData;
  words: SalesOverviewWords;
  currency: string;
  locale: string;
  /** The chart's own period picker; none where the chart follows the page alone. */
  span?: ChartSpanChoice;
}) {
  const [channel, setChannel] = useState<OverviewChannel>("all");
  const shows = (option: Exclude<OverviewChannel, "all">) => channel === "all" || channel === option;
  const money = useMemo(() => (value: number) => formatCurrency(value, currency), [currency]);
  // The axis as the design writes it: bare figures ("70", "1.2K"), the money in the tooltip.
  const compact = useMemo(() => {
    const format = new Intl.NumberFormat(`${locale}-u-nu-latn`, { notation: "compact", maximumFractionDigits: 1 });
    return (value: number) => format.format(value);
  }, [locale]);

  const labels = useMemo(() => {
    const tag = `${locale}-u-nu-latn`;
    if (data.bucket === "slot") {
      const time = new Intl.DateTimeFormat(tag, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
      // The hour alone ("1 AM", "13 Uhr", "13時"), so all twenty-four fit under the bars.
      const hour = new Intl.DateTimeFormat(tag, { hour: "numeric", timeZone: "UTC" });
      const at = (slot: number) => new Date(Date.UTC(2000, 0, 1, 0, slot * SLOT_MINUTES));
      return {
        axis: (key: string) => hour.format(at(Number(key))),
        tip: (key: string) => `${time.format(at(Number(key)))} – ${time.format(at(Number(key) + 1))}`,
      };
    }
    if (data.bucket === "month") {
      const month = new Intl.DateTimeFormat(tag, { month: "short", year: "2-digit", timeZone: "UTC" });
      const long = new Intl.DateTimeFormat(tag, { month: "long", year: "numeric", timeZone: "UTC" });
      return { axis: (key: string) => month.format(new Date(`${key}-01T00:00:00.000Z`)), tip: (key: string) => long.format(new Date(`${key}-01T00:00:00.000Z`)) };
    }
    const day = new Intl.DateTimeFormat(tag, data.points.length <= 7 ? { weekday: "short", day: "numeric", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" });
    const long = new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return { axis: (key: string) => day.format(new Date(`${key}T00:00:00.000Z`)), tip: (key: string) => long.format(new Date(`${key}T00:00:00.000Z`)) };
  }, [data.bucket, data.points.length, locale]);

  const shaped = useMemo(() => {
    const ahead = (index: number) => data.nowSlot !== null && index > data.nowSlot;
    const rows: OverviewRow[] = data.points.map((point, index) => ({
      key: point.key,
      axis: labels.axis(point.key),
      tip: labels.tip(point.key),
      value: ahead(index) ? null : valueOf(point, channel),
      till: ahead(index) ? null : point.till,
      office: ahead(index) ? null : point.net - point.till,
      previous: previousOf(point, channel),
      partial: data.nowSlot === index,
    }));
    const total = rows.reduce<number>((sum, row) => sum + (row.value ?? 0), 0);
    const empty = rows.every((row) => !row.value && !row.previous);
    return { rows, total, empty };
  }, [data, channel, labels]);

  // A comparison with nothing in it draws no grey bars and names no grey.
  const hasPrevious = words.previous !== "" && shaped.rows.some((row) => (row.previous ?? 0) !== 0);
  // Every hour named on a day: twenty-four of them.
  const ticks = data.bucket === "slot" ? shaped.rows.filter((row) => (Number(row.key) * SLOT_MINUTES) % 60 === 0).map((row) => row.key) : undefined;
  const nowKey = data.nowSlot !== null ? String(data.nowSlot) : null;

  return (
    <section data-testid="dashboard-sales-overview" className="pb-4 pt-4">
      {/* Its columns as the design spaces them: the total 490 : 585 across the row, not in the middle. */}
      <header className="grid grid-cols-1 gap-x-6 gap-y-3 lg:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,490fr)_auto_minmax(0,585fr)] xl:items-start">
        <div className="flex min-w-0 items-start gap-4 ps-1.5">
          <span className="mt-px">
            <SalesChartIcon />
          </span>
          <div className="min-w-0">
            <h2 className="text-title-3 text-ink">{words.title}</h2>
            <p className="mt-1 text-small text-balance text-ink-3">{words.subtitle}</p>
          </div>
        </div>
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ink lg:order-last lg:col-span-2 xl:order-none xl:col-span-1 xl:mt-0.5" data-testid="dashboard-sales-overview-total">
          <span className="text-figure-l">{money(shaped.total)}</span>
          <span className="text-body text-ink-2">/ {words.sales}</span>
        </p>
        <div className="flex flex-wrap items-center gap-x-[22px] gap-y-2 lg:justify-end xl:mt-0.5">
          <div className="flex flex-wrap items-center gap-x-[22px] gap-y-1" role="group" aria-label={words.channelLabel}>
            {LEGEND.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={shows(option)}
                // One channel always shows: the last one shown stays.
                disabled={channel === option}
                onClick={() => setChannel(shows(option) ? (option === "till" ? "office" : "till") : "all")}
                className="focus-visible:ring-ring-soft inline-flex items-center gap-2 rounded-sm text-small text-ink-2 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-[3px] disabled:cursor-default disabled:hover:text-ink-2"
              >
                {/* The channel's bar colour while it shows, grey while it is hidden. */}
                <span className={cn("rounded-xs size-3", shows(option) ? CHANNEL_SWATCH[option] : PREVIOUS_SWATCH)} aria-hidden />
                {words.channel[option]}
              </button>
            ))}
          </div>
          {span ? <DashboardChartSpan choice={span} /> : null}
        </div>
      </header>

      {shaped.empty ? (
        <WidgetEmpty icon={<BarChart3 />} className="mt-4 h-40">
          {words.empty}
        </WidgetEmpty>
      ) : (
        <>
          <div className="mt-5 h-[285px]" aria-hidden>
            <SalesOverviewBars
              rows={shaped.rows}
              ticks={ticks}
              nowKey={nowKey}
              channel={channel}
              money={money}
              compact={compact}
              words={{ channel: words.channel, previous: hasPrevious ? words.previous : "", now: words.now, notYet: words.notYet }}
            />
          </div>
          {/* A table ignores sr-only's 1px box and overflow and would keep its full height, stretching the page: the box is the wrapper's. */}
          <div className="sr-only">
            <table>
              <caption>{words.title}</caption>
              <thead>
                <tr>
                  <th scope="col">{words.column}</th>
                  <th scope="col">{words.channel[channel]}</th>
                  {hasPrevious ? <th scope="col">{words.previous}</th> : null}
                </tr>
              </thead>
              <tbody>
                {shaped.rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.tip}</th>
                    <td>{row.value === null ? "—" : money(row.value)}</td>
                    {hasPrevious ? <td>{row.previous === null ? "—" : money(row.previous)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
