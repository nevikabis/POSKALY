import { Children, cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { ChangePill } from "@/components/common/change-pill";
import { StatHelp } from "@/components/common/stat-strip-help";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * The most cells a strip should hold (B5): two to four figures, each at least 180 wide. A strip of more still draws
 * every cell (a figure is never dropped), wrapping onto a second line; the page's job is to say less.
 */
export const STAT_STRIP_MAX_CELLS = 4;

/**
 * A row of small figures as one divided strip (DESIGN 4.4, B5): one card, its cells split by hairlines, one line on a
 * wide screen, wrapping on a narrow one. The strip's line colour shows through the 1px gaps as the dividers, and every
 * cell grows, so a wrapped row still fills the width and leaves no empty divided cell. Rules the strip keeps itself:
 * at most one cell is tinted (the first that asks, the page's headline money figure), and a strip whose every cell is
 * `empty` is not drawn when `hideWhenEmpty` is set (a first run, a draft: a row of zeros says nothing).
 */
export function StatStrip({
  className,
  children,
  hideWhenEmpty = false,
  ...props
}: ComponentProps<"div"> & {
  /** Draw nothing while every cell says it is `empty`. */
  hideWhenEmpty?: boolean;
}) {
  const cells = Children.toArray(children);
  const isCell = (node: ReactNode): node is ReactElement<StatStripCellProps> => isValidElement(node) && node.type === StatStripCell;
  if (hideWhenEmpty && cells.length > 0 && cells.every((cell) => isCell(cell) && cell.props.empty)) return null;

  // One tint: the first cell that asks for it keeps it, the others are drawn plain.
  let tinted = false;
  const kept = cells.map((cell) => {
    if (!isCell(cell) || !cell.props.strong) return cell;
    if (!tinted) {
      tinted = true;
      return cell;
    }
    return cloneElement(cell, { strong: false });
  });

  return (
    <div data-slot="stat-strip" className={cn(
        // Below sm two cells across (a lone last one takes the width); from sm one line, wrapping.
        "bg-border border-border rounded-card shadow-card grid grid-cols-2 gap-px overflow-hidden border office:border-border-strong max-sm:[&>:last-child:nth-child(odd)]:col-span-2 sm:flex sm:flex-wrap",
        className,
      )} {...props}>
      {kept}
    </div>
  );
}

const CELL = "bg-card relative min-w-0 flex-1 px-3 py-3 sm:min-w-45 sm:px-4";

/** A long figure steps down on a phone, so its unit stays beside it (a cell is about 145 wide). */
function phoneFigureSize(value: ReactNode): string {
  const length = typeof value === "string" ? value.length : 0;
  return length > 13 ? "max-sm:text-title-3" : length > 10 ? "max-sm:text-title-2" : "";
}

interface StatStripCellProps {
  label: string;
  /** Text, or a figure with its unit ("49,605 pts"); text is also the hover title when it is cut. */
  value: ReactNode;
  /** One short line under the figure, or several (an array): each its own line in Ink 3. What a figure means goes in `help`. */
  hint?: string | readonly string[];
  tone?: "rose" | "sky";
  /** The figure the strip adds up to (the headline money figure): the one tinted cell. */
  strong?: boolean;
  /** A small icon before the label. */
  icon?: ReactNode;
  /** The change against the period before, as a fraction (0.12 is 12%); omit it where there is none to show. */
  change?: number | null;
  upIsGood?: boolean;
  /** What the change is measured against ("vs yesterday"); given, the hint keeps its own lines under the change. */
  comparison?: ReactNode;
  /** What the figure means: opens from an ⓘ beside the label, never sits inside the cell. */
  help?: ReactNode;
  /** The figure is nothing yet (0): with `hideWhenEmpty` on the strip, a strip of such cells is not drawn. */
  empty?: boolean;
}

export function StatStripCell({ label, value, hint, tone, strong = false, icon, change, upIsGood, comparison, help }: StatStripCellProps) {
  const labelLine = (
    <p className="text-caption text-ink-3 relative flex min-w-0 items-center gap-1.5 truncate font-medium">
      {/* Without an icon the label is the paragraph's own text, so the value is its next sibling, as callers read it. */}
      {icon ? (
        <>
          <span className="text-ink-3 shrink-0 [&_svg]:size-3.5" aria-hidden>
            {icon}
          </span>
          <span className="truncate">{label}</span>
        </>
      ) : (
        label
      )}
    </p>
  );
  return (
    // The tint is a layer over the card colour: a see-through cell would show the divider colour through it.
    <div className={cn(CELL, strong && "before:bg-action-soft before:pointer-events-none before:absolute before:inset-0")}>
      {help ? (
        <div className="relative flex min-w-0 items-center gap-1">
          {labelLine}
          <StatHelp label={label}>{help}</StatHelp>
        </div>
      ) : (
        labelLine
      )}
      <p
        className={cn(
          "relative mt-0.5 truncate tabular-nums text-figure-m",
          phoneFigureSize(value),
          tone === "rose" ? "text-status-danger-ink" : tone === "sky" ? "text-status-info-ink" : "text-ink",
        )}
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </p>
      {change !== undefined ? (
        <ChangePill value={change} upIsGood={upIsGood} comparison={comparison ?? (Array.isArray(hint) ? hint[0] : hint)} className="relative mt-0.5" />
      ) : null}
      {/* P3E (D-673): with its own comparison, the change pill leaves the hint its own lines (a forecast's range under its change). */}
      {change !== undefined && comparison === undefined ? null : Array.isArray(hint) ? (
        <div className="relative">
          {hint.map((line) => (
            <p key={line} className="text-caption text-ink-3 truncate" title={line}>
              {line}
            </p>
          ))}
        </div>
      ) : hint ? (
        <p className="text-caption text-ink-3 relative truncate" title={hint as string}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** The strip while its figures load: the same cells, so nothing moves when they arrive. */
export function StatStripSkeleton({ items }: { items: number }) {
  return (
    <StatStrip>
      {Array.from({ length: items }, (_, index) => (
        <div key={index} className={cn(CELL, "space-y-1.5")}>
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-5 w-20" />
        </div>
      ))}
    </StatStrip>
  );
}
