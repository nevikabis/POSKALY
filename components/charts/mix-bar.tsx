import { cn } from "@/lib/utils";
import { chartColor, plain } from "@/components/charts/scale";

export interface MixPart {
  label: string;
  value: number;
  /** A CSS colour; the next series colour in order when left out. */
  color?: string;
}

/**
 * One segmented bar with its legend (the phone's MixBar, DESIGN section
 * 4.11): for up to five parts of one whole. The segments follow the category
 * order; the legend names each with its value and share.
 */
export function MixBar({
  parts,
  format = plain,
  label,
  className,
}: {
  parts: MixPart[];
  format?: (value: number) => string;
  label: string;
  className?: string;
}) {
  const shown = parts.map((part, index) => ({ ...part, color: part.color ?? chartColor(index), value: Math.max(0, part.value) }));
  const total = shown.reduce((sum, part) => sum + part.value, 0);
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-subtle" role="img" aria-label={label}>
        {shown.map((part, index) =>
          part.value > 0 ? <div key={`${part.label}-${index}`} className="h-full" style={{ width: `${(part.value / total) * 100}%`, backgroundColor: part.color }} title={`${part.label}: ${format(part.value)}`} /> : null,
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
        {shown.map((part, index) => (
          <li key={`${part.label}-${index}`} className="inline-flex items-center gap-2 text-caption text-ink-2">
            <span className="size-2.5 rounded-sm" style={{ backgroundColor: part.color }} aria-hidden />
            <span>{part.label}</span>
            <span className="tabular-nums text-ink">{format(part.value)}</span>
            <span className="tabular-nums text-ink-3">{total > 0 ? Math.round((part.value / total) * 100) : 0}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
