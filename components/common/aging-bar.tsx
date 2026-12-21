import { STATUS_CLASSES, type StatusFamily } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

/**
 * Aging as one stacked bar and its legend (B5): what is owed, split by how late it is, instead of a strip of seven
 * cells. Each segment is as wide as its share of the total; a bucket with nothing in it takes no width and has no
 * legend entry (a row of zeros says nothing, D-83). The colours come from the status families (never a hand-picked
 * colour), and every amount is also written in the legend, so colour is never the only way to read it.
 */
export interface AgingBarSegment {
  id: string;
  label: string;
  /** The amount, in the same unit for every segment; what the widths are computed from. A negative or non-finite one counts as 0. */
  value: number;
  /** The amount as the page words it (money in the shop's currency). */
  text: string;
  family: StatusFamily;
}

const portion = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Each segment's share of the whole, in percent; all zeros when nothing is owed. */
export function agingShares(segments: readonly Pick<AgingBarSegment, "value">[]): number[] {
  const total = segments.reduce((sum, segment) => sum + portion(segment.value), 0);
  return segments.map((segment) => (total > 0 ? (portion(segment.value) / total) * 100 : 0));
}

export function AgingBar({
  segments,
  label,
  className,
  "data-testid": testId,
}: {
  segments: readonly AgingBarSegment[];
  /** What the bar says to a screen reader, e.g. "Owed by days past due". */
  label: string;
  className?: string;
  "data-testid"?: string;
}) {
  const shares = agingShares(segments);
  const filled = segments.filter((segment) => portion(segment.value) > 0);
  const summary = `${label}: ${filled.map((segment) => `${segment.label} ${segment.text}`).join(", ")}`;
  return (
    <div data-slot="aging-bar" data-testid={testId} className={cn("rounded-card border border-border bg-card p-4 shadow-card", className)}>
      <div role="img" aria-label={summary} className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
        {segments.map((segment, index) =>
          shares[index]! > 0 ? (
            <span
              key={segment.id}
              data-segment={segment.id}
              className={cn("h-full min-w-1 first:rounded-s-full last:rounded-e-full", STATUS_CLASSES[segment.family].solid)}
              style={{ flexGrow: shares[index], flexBasis: 0 }}
            />
          ) : null,
        )}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
        {filled.map((segment) => (
          <li key={segment.id} className="min-w-0">
            <p className="flex items-center gap-1.5 text-caption font-medium text-ink-3">
              <span aria-hidden className={cn("size-2.5 shrink-0 rounded-sm", STATUS_CLASSES[segment.family].solid)} />
              <span className="truncate">{segment.label}</span>
            </p>
            <p className="mt-0.5 truncate text-body font-medium tabular-nums text-ink" title={segment.text}>
              {segment.text}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
