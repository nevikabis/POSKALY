import { cn } from "@/lib/utils";
import { CHART_MUTED, chartColor, labelStep, niceScale, plain } from "@/components/charts/scale";

export interface LinePoint {
  label: string;
  value: number;
}

/**
 * A line (DESIGN section 4.11): 2px in the accent over a 10% wash, the
 * period before in the comparison grey, hairline gridlines, text in ink. The
 * lines are SVG at a stretched scale with a constant stroke; the labels are
 * text outside it, so they never stretch. Each point names itself on hover.
 */
export function Line({
  data,
  previous,
  format = plain,
  color = chartColor(0),
  height = 200,
  maxLabels = 8,
  label,
  className,
}: {
  data: LinePoint[];
  /** The period before, point for point; shorter than `data` is fine. */
  previous?: number[];
  format?: (value: number) => string;
  color?: string;
  height?: number;
  maxLabels?: number;
  label: string;
  className?: string;
}) {
  const top = Math.max(0, ...data.map((point) => point.value), ...(previous ?? []));
  const { max, ticks } = niceScale(top);
  const count = Math.max(2, data.length);
  const x = (index: number) => (index / (count - 1)) * 100;
  const y = (value: number) => 100 - (Math.max(0, value) / max) * 100;
  const path = (values: number[]) => values.map((value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(2)} ${y(value).toFixed(2)}`).join(" ");
  const values = data.map((point) => point.value);
  const step = labelStep(data.length, maxLabels);
  return (
    <div className={cn("flex gap-2", className)} role="img" aria-label={label}>
      <div className="relative w-10 shrink-0 text-caption text-ink-3" style={{ height }} aria-hidden>
        {ticks.map((tick) => (
          <span key={tick} className="absolute end-0 translate-y-1/2 tabular-nums" style={{ bottom: `${(tick / max) * 100}%` }}>
            {format(tick)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="block w-full overflow-visible" style={{ height }} aria-hidden>
          {ticks.map((tick) => (
            <line key={tick} x1="0" x2="100" y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {values.length > 1 ? <path d={`${path(values)} L100 100 L0 100 Z`} fill={color} fillOpacity={0.1} /> : null}
          {previous && previous.length > 1 ? <path d={path(previous)} fill="none" stroke={CHART_MUTED} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
          {values.length > 1 ? <path d={path(values)} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null}
          {data.map((point, index) => (
            <rect key={`${point.label}-${index}`} x={x(index) - 50 / (count - 1)} y="0" width={100 / (count - 1)} height="100" fill="transparent">
              <title>{`${point.label}: ${format(point.value)}${previous?.[index] != null ? ` (${format(previous[index]!)})` : ""}`}</title>
            </rect>
          ))}
        </svg>
        <div className="relative mt-2 h-4" aria-hidden>
          {data.map((point, index) =>
            index % step === 0 ? (
              <span key={`${point.label}-${index}`} className="absolute -translate-x-1/2 whitespace-nowrap text-caption text-ink-3 first:translate-x-0 rtl:translate-x-1/2 rtl:first:translate-x-0" style={{ insetInlineStart: `${x(index)}%` }}>
                {point.label}
              </span>
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}
