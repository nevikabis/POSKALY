import type { ReactNode } from "react";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";

/**
 * Deprecated (B5): the admin lists' own stat card is retired; this is a thin adapter onto `StatStrip` so the callers
 * that have not moved yet (the brands and categories pages, `AdminListSkeleton`) draw the one strip. New code uses
 * `StatStrip` and `StatStripCell`; delete this file with its last caller.
 */
export interface AdminStatsStripItem {
  title: string;
  value: string | number;
  /** What the figure means: it opens from the cell's ⓘ (or, beside a `change`, says what it compares with). */
  description: string;
  icon: ReactNode;
  /** Ignored: the strip draws every icon in Ink 3. */
  iconClassName?: string;
  /** The change against the period before, as a fraction (0.12 is 12%). */
  change?: number | null;
  /** False where a rise is bad news (returns, costs). */
  upIsGood?: boolean;
}

interface AdminStatsStripProps {
  items: AdminStatsStripItem[];
  /** Ignored: the cells follow the strip's own rules (at least 180 wide, wrapping). */
  columnsClassName?: string;
}

export function AdminStatsStrip({ items }: AdminStatsStripProps) {
  return (
    <StatStrip>
      {items.map((item) => (
        <StatStripCell
          key={item.title}
          label={item.title}
          icon={item.icon}
          value={typeof item.value === "number" ? item.value.toLocaleString() : item.value}
          change={item.change}
          upIsGood={item.upIsGood}
          comparison={item.change !== undefined ? item.description : undefined}
          help={item.change === undefined ? item.description : undefined}
        />
      ))}
    </StatStrip>
  );
}

interface AdminStatsStripSkeletonProps {
  items?: number;
  /** Ignored, as on the strip. */
  columnsClassName?: string;
}

/** The strip while its counts load: the same cells as the real one, so the page does not reflow. */
export function AdminStatsStripSkeleton({ items = 5 }: AdminStatsStripSkeletonProps) {
  return <StatStripSkeleton items={items} />;
}
