import { cn } from "@/lib/utils";
import { CHART_MUTED, chartColor, labelStep, niceScale, plain } from "@/components/charts/scale";

export interface BarDatum {
  label: string;
  value: number;
  /** The period before's figure at the same place; drawn beside, in the comparison grey. */
  previous?: number | null;
  /** An earlier period: drawn lighter than this one. */
  earlier?: boolean;
}

/**
 * Vertical bars (DESIGN section 4.11): rounded tops, at most 24px wide, this
 * period in full colour and earlier ones lighter, hairline gridlines, text in
 * ink. `average` draws a dashed line with its value; `target` a dashed line in
 * the danger colour. The chart is an image with a label; its table is the
 * ChartFrame's view of the same data, and each bar names itself on hover.
 */
export function Bars({
  data,
  format = plain,
  color = chartColor(0),
  average,
  target,
  height = 220,
  maxLabels = 12,
  label,
  className,
}: {
  data: BarDatum[];
  format?: (value: number) => string;
  /** The bars' colour: a CSS colour, the accent by default. */
  color?: string;
  average?: number;
  target?: number;
  height?: number;
  /** At most this many bottom labels are drawn; a longer series skips some. */
  maxLabels?: number;
  /** The chart's name for a screen reader. */
  label: string;
  className?: string;
}) {
  const top = Math.max(0, ...data.flatMap((row) => [row.value, row.previous ?? 0]), average ?? 0, target ?? 0);
  const { max, ticks } = niceScale(top);
  const at = (value: number) => `${(Math.max(0, value) / max) * 100}%`;
  const step = labelStep(data.length, maxLabels);
  const hasPrevious = data.some((row) => row.previous != null);
  return (
    <div className={cn("flex gap-2", className)} role="img" aria-label={label}>
      <div className="relative w-10 shrink-0 text-caption text-ink-3" style={{ height }} aria-hidden>
        {ticks.map((tick) => (
          <span key={tick} className="absolute end-0 translate-y-1/2 tabular-nums" style={{ bottom: at(tick) }}>
            {format(tick)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative" style={{ height }}>
          {ticks.map((tick) => (
            <div key={tick} className="absolute inset-x-0 border-t border-border" style={{ bottom: at(tick) }} aria-hidden />
          ))}
          <div className="absolute inset-0 flex items-end" aria-hidden>
            {data.map((row, index) => (
              <div key={`${row.label}-${index}`} className="group relative flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 px-px" title={`${row.label}: ${format(row.value)}`}>
                {hasPrevious ? <div className="w-full max-w-3 rounded-t-chart" style={{ height: at(row.previous ?? 0), backgroundColor: CHART_MUTED }} /> : null}
                <div className={cn("w-full rounded-t-chart", hasPrevious ? "max-w-3" : "max-w-6")} style={{ height: at(row.value), backgroundColor: color, opacity: row.earlier ? 0.4 : 1 }} />
                <span
                  className="pointer-events-none absolute z-10 hidden -translate-y-full whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-caption text-ink shadow-e2 group-hover:block"
                  style={{ bottom: at(Math.max(row.value, row.previous ?? 0)) }}
                >
                  {row.label}: {format(row.value)}
                </span>
              </div>
            ))}
          </div>
          {average != null ? <ReferenceLine value={format(average)} y={at(average)} tone="average" /> : null}
          {target != null ? <ReferenceLine value={format(target)} y={at(target)} tone="target" /> : null}
        </div>
        <div className="mt-2 flex" aria-hidden>
          {data.map((row, index) => (
            <span key={`${row.label}-${index}`} className={cn("flex min-w-0 flex-1 justify-center text-caption text-ink-3", step === 1 && "overflow-hidden")}>
              {/* With some labels left out, one may be wider than its own bar: it has the room of its silent neighbours. */}
              {index % step === 0 ? <span className={step === 1 ? "truncate" : "whitespace-nowrap"}>{row.label}</span> : null}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A dashed line across the plot with its value at the end: the average in ink, the target in the danger colour (Quicken). */
function ReferenceLine({ y, value, tone }: { y: string; value: string; tone: "average" | "target" }) {
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 border-t border-dashed", tone === "target" ? "border-status-danger" : "border-ink-3")} style={{ bottom: y }} aria-hidden>
      <span className={cn("absolute end-0 -translate-y-full rounded-sm bg-card px-1 text-caption tabular-nums", tone === "target" ? "text-status-danger-ink" : "text-ink-2")}>{value}</span>
    </div>
  );
}
