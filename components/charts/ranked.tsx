import { cn } from "@/lib/utils";
import { chartColor, plain } from "@/components/charts/scale";

export interface RankedDatum {
  label: string;
  value: number;
}

/**
 * Horizontal ranked bars, the answer for more than five parts instead of a
 * donut (DESIGN section 4.11): the name, a bar in the accent, the value and
 * its share of the whole. Sorted largest first unless `sorted` is false.
 */
export function Ranked({
  data,
  format = plain,
  color = chartColor(0),
  sorted = true,
  limit,
  label,
  className,
}: {
  data: RankedDatum[];
  format?: (value: number) => string;
  color?: string;
  sorted?: boolean;
  /** Show only the first n rows. */
  limit?: number;
  label: string;
  className?: string;
}) {
  const rows = (sorted ? [...data].sort((a, b) => b.value - a.value) : data).slice(0, limit ?? data.length);
  const total = data.reduce((sum, row) => sum + Math.max(0, row.value), 0);
  const top = Math.max(0, ...rows.map((row) => row.value));
  return (
    <ol className={cn("flex flex-col gap-3", className)} aria-label={label}>
      {rows.map((row, index) => {
        const share = total > 0 ? Math.round((Math.max(0, row.value) / total) * 100) : 0;
        return (
          <li key={`${row.label}-${index}`} className="flex flex-col gap-1">
            <div className="flex items-baseline gap-3 text-small">
              <span className="min-w-0 flex-1 truncate text-ink">{row.label}</span>
              <span className="tabular-nums text-ink">{format(row.value)}</span>
              <span className="w-10 text-end text-caption tabular-nums text-ink-3">{share}%</span>
            </div>
            <div className="h-2 rounded-full bg-subtle" aria-hidden>
              <div className="h-full rounded-full" style={{ width: `${top > 0 ? (Math.max(0, row.value) / top) * 100 : 0}%`, backgroundColor: color }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
