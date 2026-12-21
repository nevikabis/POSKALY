"use client";

import { Bar, CartesianGrid, Cell, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CHANNEL_FILL, CHANNEL_SWATCH, PREVIOUS_FILL, PREVIOUS_SWATCH } from "@/components/dashboard/sales-overview-colors";
import { useTextDirection } from "@/hooks/use-text-direction";
import { getNiceMax } from "@/lib/reports/chart-scale";
import { cn } from "@/lib/utils";

/** A bar segment's outline as recharts hands it to a custom shape (and a Cell's class and opacity with it). */
interface SegmentProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  className?: string;
  fillOpacity?: number;
  payload?: { tillShown?: number | null; officeShown?: number | null };
}

/**
 * Web glow-up (the owner, 24 Nov: "all bar tops rounded"): a segment whose top is the top of its bar gets round top
 * corners, whatever the channel; a segment under another stays square where they meet. A refund below zero stays square.
 */
function roundedTop(radius: number, isTop: (row: NonNullable<SegmentProps["payload"]>) => boolean) {
  function Segment(props: unknown) {
    const { x = 0, y = 0, width = 0, height = 0, fill, className, fillOpacity, payload } = props as SegmentProps;
    if (!width || !height) return <g />;
    const r = height > 0 && payload && isTop(payload) ? Math.min(radius, width / 2, height) : 0;
    const top = height > 0 ? y : y + height;
    const tall = Math.abs(height);
    const d = r
      ? `M${x},${top + tall}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${top + tall}Z`
      : `M${x},${top}h${width}v${tall}h${-width}Z`;
    return <path d={d} fill={fill} className={className} fillOpacity={fillOpacity} />;
  }
  return Segment;
}

const positive = (value: number | null | undefined) => (value ?? 0) > 0;
/** The till's part is a bar's top when the back office has nothing on it; the back office's always is. */
const TILL_SHAPE = roundedTop(5, (row) => !positive(row.officeShown));
const OFFICE_SHAPE = roundedTop(5, () => true);

/** Where a sale was rung up: anywhere, at a register, or in the back office. */
export type OverviewChannel = "all" | "till" | "office";

export interface OverviewRow {
  key: string;
  /** The axis's short name ("9 AM", "Oct 14"). */
  axis: string;
  /** The tooltip's and the table's full name ("9:15 AM – 9:30 AM"). */
  tip: string;
  /** The channel's net sales; null for a bucket still ahead (today after now). */
  value: number | null;
  till: number | null;
  office: number | null;
  /** The comparison window's net sales at the same place; null for all time. */
  previous: number | null;
  /** The slot now is in, still filling. */
  partial: boolean;
}

/** Ticks on whole steps of the ceiling's own unit, as the overview's other charts draw them. */
function ticksOf(max: number): number[] {
  const unit = 10 ** Math.floor(Math.log10(max));
  const lead = Math.round(max / unit);
  const steps = lead === 1 ? 5 : lead === 2 ? 4 : lead === 5 ? 5 : Math.max(1, lead);
  return Array.from({ length: steps + 1 }, (_, index) => (max / steps) * index);
}

/**
 * The sales overview's chart (dashboard v4, after the Figma design): two
 * bars a bucket, one over the other on the same band — the comparison
 * window's in a light grey behind, the period's own in front, its till sales
 * near black with the back office's stacked on them in blue (the slot now is
 * in lighter, still filling) — and a dashed line where now is. Where the
 * period sold less than its comparison, the grey shows above. The bars are
 * the channels the legend shows, in the legend's colours. One axis, from
 * zero.
 */
export function SalesOverviewBars({
  rows,
  ticks,
  nowKey,
  channel,
  money,
  compact,
  words,
}: {
  rows: OverviewRow[];
  /** The buckets the axis names; every one (as space allows) when left out. */
  ticks?: string[];
  nowKey: string | null;
  channel: OverviewChannel;
  money: (value: number) => string;
  compact: (value: number) => string;
  /** `previous` is the comparison window's name, empty when it has nothing to draw. */
  words: { channel: Record<OverviewChannel, string>; previous: string; now: string; notYet: string };
}) {
  const [frame, rtl] = useTextDirection<HTMLDivElement>();
  // The channels the legend shows, each its own part of the stack.
  const shown = rows.map((row) => ({ ...row, tillShown: channel === "office" ? null : row.till, officeShown: channel === "till" ? null : row.office }));
  // Stacked by sign: what sold rises from zero, a channel that refunded more than it sold falls below it.
  const values = shown.flatMap((row) => {
    const parts = [row.tillShown ?? 0, row.officeShown ?? 0];
    const up = parts.reduce((sum, part) => sum + Math.max(0, part), 0);
    const down = parts.reduce((sum, part) => sum + Math.min(0, part), 0);
    return [up, down, row.previous ?? 0];
  });
  const top = Math.max(0, ...values);
  const max = top > 0 ? getNiceMax(top) : 1;
  const floor = Math.min(0, ...values);
  const axisOf = new Map(rows.map((row) => [row.key, row.axis]));
  const many = rows.length > 40;
  return (
    <div ref={frame} className="h-full w-full">
      <ResponsiveContainer width="100%" height="100%">
        {/* The bars fill most of their slot (the owner, 24 Nov), and its plot from 49px in to the edge (right to left, as far in as the longer figures need). */}
        <ComposedChart data={shown} stackOffset="sign" margin={{ top: 18, right: 0, left: rtl ? 4 : -12, bottom: 0 }} barCategoryGap={many ? "6%" : "24%"}>
          {/* The grey bars' own axis, the same bands as the shown one, so each sits right behind its own. */}
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis xAxisId="previous" dataKey="key" hide />
          <XAxis
            dataKey="key"
            axisLine={false}
            tickLine={false}
            ticks={ticks}
            // Every hour named where they fit; a narrow chart drops some rather than overlap them.
            interval="preserveStartEnd"
            minTickGap={ticks ? 4 : 16}
            tick={{ fontSize: 12, fill: "var(--subtle-foreground)" }}
            tickFormatter={(key: string) => axisOf.get(key) ?? key}
            // The design's hours 30px under the bars.
            height={50}
            dy={23}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            // Right-to-left figures are words ("20 ألف"), wider than "20K": the axis takes the room they need.
            width={rtl ? "auto" : 61}
            tickMargin={16}
            domain={[floor, max]}
            ticks={floor < 0 ? undefined : ticksOf(max)}
            // Right to left, an "end" anchor would run the figures into the plot.
            tick={{ fontSize: 12, fill: "var(--subtle-foreground)", textAnchor: rtl ? "start" : "end" }}
            tickFormatter={(value) => compact(Number(value))}
          />
          <Tooltip
            cursor={{ fill: "var(--subtle)" }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as OverviewRow | undefined) : undefined;
              if (!row) return null;
              return (
                <div className="min-w-48 rounded-md border border-border bg-card px-3 py-2 text-caption text-ink shadow-e2">
                  <p className="font-medium">{row.tip}</p>
                  {row.value === null ? (
                    <p className="mt-1 text-ink-2">{words.notYet}</p>
                  ) : (
                    <>
                      <p className="mt-1 flex items-center gap-2">
                        {channel === "all" ? null : <span className={cn("size-2 rounded-[2px]", CHANNEL_SWATCH[channel])} aria-hidden />}
                        <span className="text-ink-2">{words.channel[channel]}</span>
                        <span className="ms-auto font-semibold tabular-nums">{money(row.value)}</span>
                      </p>
                      {channel === "all" && row.till !== null && row.office !== null ? (
                        <>
                          <p className="mt-0.5 flex items-center gap-2 text-ink-2">
                            <span className={cn("size-2 rounded-[2px]", CHANNEL_SWATCH.till)} aria-hidden />
                            <span>{words.channel.till}</span>
                            <span className="ms-auto tabular-nums">{money(row.till)}</span>
                          </p>
                          <p className="mt-0.5 flex items-center gap-2 text-ink-2">
                            <span className={cn("size-2 rounded-[2px]", CHANNEL_SWATCH.office)} aria-hidden />
                            <span>{words.channel.office}</span>
                            <span className="ms-auto tabular-nums">{money(row.office)}</span>
                          </p>
                        </>
                      ) : null}
                    </>
                  )}
                  {words.previous && row.previous !== null ? (
                    <p className="mt-1 flex items-center gap-2">
                      <span className={cn("size-2 rounded-[2px]", PREVIOUS_SWATCH)} aria-hidden />
                      <span className="text-ink-2">{words.previous}</span>
                      <span className="ms-auto tabular-nums">{money(row.previous)}</span>
                    </p>
                  ) : null}
                </div>
              );
            }}
          />
          {words.previous ? (
            <Bar xAxisId="previous" dataKey="previous" radius={[5, 5, 0, 0]} maxBarSize={28} fill={PREVIOUS_FILL} animationDuration={0} />
          ) : null}
          <Bar dataKey="tillShown" stackId="now" shape={TILL_SHAPE} maxBarSize={28} animationDuration={0}>
            {shown.map((row) => (
              <Cell key={row.key} className={CHANNEL_FILL.till} fillOpacity={row.partial ? 0.45 : 1} />
            ))}
          </Bar>
          <Bar dataKey="officeShown" stackId="now" shape={OFFICE_SHAPE} maxBarSize={28} animationDuration={0}>
            {shown.map((row) => (
              <Cell key={row.key} className={CHANNEL_FILL.office} fillOpacity={row.partial ? 0.5 : 1} />
            ))}
          </Bar>
          {nowKey && axisOf.has(nowKey) ? (
            <ReferenceLine
              x={nowKey}
              stroke="var(--subtle-foreground)"
              strokeDasharray="3 3"
              label={{ value: words.now, position: "top", fontSize: 12, fill: "var(--subtle-foreground)" }}
            />
          ) : null}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
