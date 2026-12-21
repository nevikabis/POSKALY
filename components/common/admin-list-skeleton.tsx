import { Skeleton } from "@/components/ui/skeleton";
import { AdminStatsStripSkeleton } from "@/components/common/admin-stats-strip";
import { LoadErrorState, type LoadErrorProps } from "@/components/common/empty-state";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Route-level placeholder for the admin's list surfaces (categories,
 * collections, brands, inventory, reviews, transfers).
 *
 * The tables themselves already draw skeleton rows once they are mounted
 * (`loadingMode="rows"` in components/ui/data-table/data-table.tsx). The gap
 * this fills is earlier: those pages are server components that run Mongo
 * aggregations for the stats strip before they render anything at all, so the
 * route shows a blank frame until that finishes. Exported for use from
 * `loading.tsx`, which Next renders during exactly that window.
 *
 * Mirrors the list frame of DESIGN A1: the page header line (title and the
 * primary action), the optional stats strip (one card, N divided cells),
 * underline tabs, the search row, then one card with a subtle header row and
 * the rows, and the foot.
 *
 * Back-office plan B7: the skeleton always draws the page's real header and actions (`header`), only the body is a
 * skeleton; a failed or over-slow load swaps the body for `error` ("Couldn't load {thing}" and Retry).
 */

interface AdminListSkeletonProps {
  /** Stats-strip cells; 0 for pages without a strip (e.g. transfers). */
  stats?: number;
  /** Tailwind column class for the strip, matching the page's own. */
  statsColumnsClassName?: string;
  /** Table columns, excluding the checkbox and row-action columns. */
  columns?: number;
  rows?: number;
  /** Underline tabs in the toolbar; 0 to omit the tab strip. */
  tabs?: number;
  /** Leading select-all checkbox column. */
  selectable?: boolean;
  /** Trailing row-actions column. */
  rowActions?: boolean;
  /** First cell carries a 40px thumbnail (products, categories, reviews). */
  thumbnail?: boolean;
  /**
   * Buttons in the title row. Usually 1: `admin-commerce-table-header.ts` puts
   * Import/Export in the toolbar, not the header, so only the primary "Add …"
   * button lives here. Reviews has none.
   */
  headerActions?: number;
  /** The Import/Export pill on the right of the search row. */
  toolbarAction?: boolean;
  className?: string;
  /** The page's real header (title, count, actions). Left out, the header is drawn as a skeleton too. */
  header?: ReactNode;
  /** Swaps everything under the header for the error state. */
  error?: LoadErrorProps;
}

export function AdminListSkeleton({
  stats = 5,
  statsColumnsClassName,
  columns = 5,
  rows = 5,
  tabs = 4,
  selectable = true,
  rowActions = true,
  thumbnail = true,
  headerActions = 1,
  toolbarAction = true,
  className,
  header,
  error,
}: AdminListSkeletonProps) {
  if (error) {
    return (
      <div className={cn("space-y-4", className)}>
        {header}
        <LoadErrorState {...error} />
      </div>
    );
  }
  return (
    <div className={cn("space-y-4", className)}>
      {/* Page header: the real one when the page has it, else its title and the primary action */}
      {header ?? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Skeleton className="h-7 w-40" />
          {headerActions > 0 && (
            <div className="flex items-center gap-2">
              {Array.from({ length: headerActions }).map((_, index) => (
                <Skeleton key={index} className="h-9 w-36 rounded-control" />
              ))}
            </div>
          )}
        </div>
      )}

      {stats > 0 && (
        <AdminStatsStripSkeleton
          items={stats}
          columnsClassName={statsColumnsClassName}
        />
      )}

      {/* Underline tabs */}
      {tabs > 0 && (
        <div className="flex items-center gap-5 border-b border-border pb-3">
          {Array.from({ length: tabs }).map((_, index) => (
            <Skeleton key={index} className="h-4 w-16" />
          ))}
        </div>
      )}

      {/* Search + filters */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Skeleton className="h-9 w-full rounded-control lg:max-w-[520px]" />
        {toolbarAction && <Skeleton className="h-8 w-32 rounded-control" />}
      </div>

      {/* One card: a subtle header row, then the rows */}
      <div className="overflow-hidden rounded-card border border-border bg-card shadow-card">
        <div className="flex items-center gap-4 bg-subtle px-6 py-3">
          {selectable && <Skeleton className="h-4 w-4 rounded-sm" />}
          {Array.from({ length: columns }).map((_, index) => (
            <Skeleton
              key={index}
              className={cn("h-3", index === 0 ? "w-32 flex-1" : "w-20")}
            />
          ))}
          {rowActions && <Skeleton className="ms-auto h-3 w-16" />}
        </div>

        {Array.from({ length: rows }).map((_, rowIndex) => (
          <div
            key={rowIndex}
            className="flex items-center gap-4 border-t border-border px-6 py-3"
          >
            {selectable && <Skeleton className="h-4 w-4 rounded-sm" />}
            {Array.from({ length: columns }).map((_, colIndex) =>
              colIndex === 0 ? (
                <div
                  key={colIndex}
                  className="flex flex-1 items-center gap-3"
                >
                  {thumbnail && (
                    <Skeleton className="h-10 w-10 shrink-0 rounded-tile" />
                  )}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
              ) : (
                <Skeleton key={colIndex} className="h-4 w-20" />
              ),
            )}
            {rowActions && (
              <Skeleton className="ms-auto h-8 w-24 rounded-control" />
            )}
          </div>
        ))}
      </div>

      {/* Foot */}
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-44" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-20 rounded-control" />
          <Skeleton className="h-8 w-20 rounded-control" />
        </div>
      </div>
    </div>
  );
}
