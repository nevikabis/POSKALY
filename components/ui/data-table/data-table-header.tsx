"use client";

import Link from "@/components/language/link";
import { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { useTranslations } from "next-intl";
import type { DataTableAction, DataTableBulkAction } from "./types";

/** The header shows this many Secondary buttons; the rest go in the ⋯ menu. */
const MAX_SECONDARY_BUTTONS = 2;

interface DataTableHeaderProps<T> {
  title?: string;
  /** A line under the title: what the list is for. */
  description?: string;
  titleIcon?: ReactNode;
  actions?: DataTableAction[];
  selectedCount?: number;
  /** "3 selected", worded by the table; absent, English. */
  selectedLabel?: string;
  bulkActions?: DataTableBulkAction<T>[];
  selectedItems?: T[];
  isLoading?: boolean;
  /** How many records the list holds (all pages), shown beside the title (DESIGN §4.7). */
  count?: number;
  /** Before the actions: the list/grid switch (gridView). */
  viewSwitch?: ReactNode;
}

export function DataTableHeader<T>({
  title,
  description,
  titleIcon,
  actions = [],
  selectedCount = 0,
  selectedLabel,
  bulkActions,
  selectedItems = [],
  isLoading = false,
  count,
  viewSwitch,
}: DataTableHeaderProps<T>) {
  const t = useTranslations("ui.dataTable");
  if (isLoading) {
    return (
      <div className="flex items-center justify-between pb-4">
        <div className="flex items-center gap-4">
          <Skeleton className="h-8 w-32" />
          <div className="flex items-center gap-1">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-16" />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-20" />
          ))}
        </div>
      </div>
    );
  }

  // Group actions: primary (with variant default) and secondary
  const primaryAction = actions.find(
    (a) => a.variant === "default" || (!a.variant && actions.indexOf(a) === actions.length - 1)
  );
  const secondaryActions = actions.filter((a) => a !== primaryAction);
  // B1/B4: at most two Secondary buttons beside the Primary; the rest wait in the ⋯ menu.
  const shownSecondary = secondaryActions.slice(0, MAX_SECONDARY_BUTTONS);
  const menuSecondary = secondaryActions.slice(MAX_SECONDARY_BUTTONS);

  return (
    // Web glow-up (DESIGN §4.7): the page header: Title 1 with the count, one line in Ink 2, the actions.
    <div className="flex flex-col gap-3 pb-5 sm:flex-row sm:items-end sm:justify-between">
      {/* Left side: Title */}
      <div className="flex min-w-0 flex-col gap-1">
        {title && (
          <h1 className="flex items-center gap-2 text-title-1 text-foreground [&_svg]:size-6 [&_svg]:text-ink-3">
            {titleIcon}
            {title}
            {typeof count === "number" ? (
              <span className="font-normal tabular-nums text-ink-3">{count.toLocaleString()}</span>
            ) : null}
          </h1>
        )}
        {description ? <p className="max-w-3xl text-body text-ink-2">{description}</p> : null}
      </div>

      {/* Right side: Actions or Bulk Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {viewSwitch}
        {selectedCount > 0 && bulkActions && bulkActions.length > 0 ? (
          // Bulk actions when items are selected
          <>
            <span className="me-2 text-small text-ink-2">
              {selectedLabel ?? `${selectedCount} selected`}
            </span>
            {bulkActions.map((action) => (
              <Button
                key={action.id}
                variant={action.variant || "outline"}
               
                onClick={() => action.onClick(selectedItems)}
                disabled={action.disabled}
              >
                {action.icon}
                <span>{action.label}</span>
              </Button>
            ))}
          </>
        ) : (
          // Normal actions
          <>
            {shownSecondary.map((action) =>
              action.href ? (
                <Button
                  key={action.id}
                  variant={action.variant || "outline"}
                 
                  asChild
                  disabled={action.disabled}
                >
                  <Link href={action.href}>
                    {action.icon}
                    <span>{action.label}</span>
                  </Link>
                </Button>
              ) : (
                <Button
                  key={action.id}
                  variant={action.variant || "outline"}
                 
                  onClick={action.onClick}
                  disabled={action.disabled}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </Button>
              )
            )}

            {menuSecondary.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label={t("openMenu")}>
                    <Ellipsis className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {menuSecondary.map((action) =>
                    action.href ? (
                      <DropdownMenuItem key={action.id} asChild disabled={action.disabled}>
                        <Link href={action.href}>
                          {action.icon}
                          <span>{action.label}</span>
                        </Link>
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem key={action.id} onClick={action.onClick} disabled={action.disabled}>
                        {action.icon}
                        <span>{action.label}</span>
                      </DropdownMenuItem>
                    ),
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* Primary action button */}
            {primaryAction &&
              (primaryAction.href ? (
                <Button asChild disabled={primaryAction.disabled} className={primaryAction.className}>
                  <Link href={primaryAction.href}>
                    {primaryAction.icon}
                    <span>
                      {primaryAction.label}
                    </span>
                  </Link>
                </Button>
              ) : (
                <Button
                 
                  onClick={primaryAction.onClick}
                  disabled={primaryAction.disabled}
                  className={primaryAction.className}
                >
                  {primaryAction.icon}
                  <span>
                    {primaryAction.label}
                  </span>
                </Button>
              ))}
          </>
        )}
      </div>
    </div>
  );
}
