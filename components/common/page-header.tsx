import * as React from "react";

import { cn } from "@/lib/utils";
import { HeaderActions, HeaderInfo, type HeaderMore, type HeaderSecondary } from "@/components/common/header-actions";
import { Skeleton } from "@/components/ui/skeleton";

export interface PageHeaderProps {
  /** The page's name; rendered as the one <h1>. */
  title: React.ReactNode;
  /** A number beside the title in Ink 3 ("Products 193"). */
  count?: React.ReactNode;
  /** A status pill or badge beside the title (forms, A3). */
  status?: React.ReactNode;
  /** One line in Ink 2 under the title, at most 90 characters; the rest goes in `info`. */
  description?: React.ReactNode;
  /** What does not fit the description line: opens from an ⓘ beside it. */
  info?: React.ReactNode;
  /** At most two Secondary buttons, by type (a third does not compile), before the menu and the Primary. */
  secondary?: HeaderSecondary;
  /** @deprecated The old way in, as a node, drawn in the same cluster after `secondary`; move callers to `secondary` (typed to two buttons). */
  actions?: React.ReactNode;
  /** The ⋯ menu, between the secondary actions and the Primary: its entries, or a node the caller built. */
  more?: HeaderMore;
  /** The one Primary button; full width at phone size. */
  primary?: React.ReactNode;
  /** Anything under the header (underline tabs, a strip). */
  children?: React.ReactNode;
  className?: string;
}

/**
 * The header of every page (DESIGN 4.7, P6, B1): Title 1 with the count, a status beside it, one line in Ink 2 (an ⓘ
 * for the rest), and at the end at most two Secondary actions, a ⋯ menu and the Primary. On a phone the actions drop
 * under the title and the Primary spans the width. No hairline under it and no back link: the breadcrumb in the top
 * bar does that job. Its width is the page's (`PageShell`).
 */
function PageHeader({
  title,
  count,
  status,
  description,
  info,
  secondary,
  actions,
  more,
  primary,
  children,
  className,
}: PageHeaderProps) {
  const hasCount = count !== undefined && count !== null && count !== false;
  return (
    <header data-slot="page-header" className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 break-words text-title-1 text-ink">
              {title}
              {hasCount ? (
                <span className="ms-2 font-medium text-ink-3 tabular-nums">{count}</span>
              ) : null}
            </h1>
            {status ? <div className="flex shrink-0 items-center">{status}</div> : null}
          </div>
          {description || info ? (
            <div className="mt-1 flex items-center gap-1">
              {description ? <p className="min-w-0 text-body text-ink-2">{description}</p> : null}
              {info ? <HeaderInfo>{info}</HeaderInfo> : null}
            </div>
          ) : null}
        </div>
        <HeaderActions slot="page-header-actions" secondary={secondary} actions={actions} more={more} primary={primary} />
      </div>
      {children ? <div className="mt-4">{children}</div> : null}
    </header>
  );
}

export interface PageHeaderSkeletonProps {
  /** Show the one-line description bar. Default true. */
  description?: boolean;
  /** How many action buttons to hint at (0 to 3). Default 1. */
  actions?: number;
  className?: string;
}

/** The header's shape while the page loads: same height as the real one, so nothing jumps. */
function PageHeaderSkeleton({ description = true, actions = 1, className }: PageHeaderSkeletonProps) {
  return (
    <div
      data-slot="page-header-skeleton"
      aria-hidden="true"
      className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", className)}
    >
      <div className="min-w-0 flex-1 basis-64">
        <Skeleton className="h-[30px] w-48 max-w-full" />
        {description ? <Skeleton className="mt-2 h-5 w-72 max-w-full" /> : null}
      </div>
      {actions > 0 ? (
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {Array.from({ length: Math.min(actions, 3) }, (_, i) => (
            <Skeleton key={i} className="h-9 w-28 rounded-button max-sm:flex-1" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export { PageHeader, PageHeaderSkeleton };
