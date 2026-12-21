"use client";

import { Fragment, useState, type ReactNode } from "react";
import Link from "@/components/language/link";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { DataTableAction } from "./types";

interface DataTableRowActionsProps {
  actions: DataTableAction[];
  variant?: "dropdown" | "inline" | "inline-soft" | "split";
  /** A folded row (`column.phone`) has no room for the next step's button below sm: there it is the menu's first item. */
  nextInMenuOnPhone?: boolean;
}

/** Below the kit's `sm`, where a table may fold. Asked when a menu opens, never while rendering. */
const onPhone = () => typeof window.matchMedia === "function" && window.matchMedia("(width < 40rem)").matches;

export function DataTableRowActions({
  actions,
  variant = "dropdown",
  nextInMenuOnPhone = false,
}: DataTableRowActionsProps) {
  const t = useTranslations("ui.dataTable");
  const [nextInMenu, setNextInMenu] = useState(false);
  if (actions.length === 0) return null;

  const renderInlineAction = (
    action: DataTableAction,
    className: string,
  ) => {
    const resolvedClassName = cn(
      className,
      action.variant === "destructive" &&
        "hover:bg-status-danger-soft hover:text-status-danger-ink",
      action.disabled && "pointer-events-none opacity-40",
      action.className,
    );

    if (action.href) {
      return (
        <Link
          href={action.href}
          className={resolvedClassName}
          aria-disabled={action.disabled}
          tabIndex={action.disabled ? -1 : undefined}
          title={action.label}
        >
          {action.icon}
          <span className="sr-only">{action.label}</span>
        </Link>
      );
    }

    return (
      <button
        type="button"
        className={resolvedClassName}
        onClick={action.onClick}
        disabled={action.disabled}
        title={action.label}
      >
        {action.icon}
        <span className="sr-only">{action.label}</span>
      </button>
    );
  };

  const groupedInline = (soft: boolean) => (
    <div
      className={cn(
        "inline-flex cursor-default items-stretch overflow-hidden rounded-control border border-border",
        soft ? "bg-subtle" : "bg-card",
      )}
    >
      {actions.map((action, index) => (
        <span key={action.id} className="flex items-stretch">
          {index > 0 && <span className="w-px bg-border" />}
          {renderInlineAction(
            action,
            "flex size-8 cursor-pointer items-center justify-center text-ink-2 transition-colors hover:bg-muted hover:text-foreground focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-soft",
          )}
        </span>
      ))}
    </div>
  );

  if (variant === "inline") return groupedInline(false);
  if (variant === "inline-soft") return groupedInline(true);

  // A hint (e.g. why an action is disabled) sits on its own muted line so the
  // action name stays on one line instead of wrapping inside a narrow menu.
  const renderMenuLabel = (action: DataTableAction) => (
    <span className="flex min-w-0 flex-col">
      <span>{action.label}</span>
      {action.hint ? (
        <span className="text-caption leading-tight text-ink-3">{action.hint}</span>
      ) : null}
    </span>
  );

  // Icons on every item (DESIGN 4.8, Miro M14): an item without one gets an empty slot, so the words line up.
  const renderMenuItem = (action: DataTableAction, menuHasIcons: boolean) => {
    const destructive = action.variant === "destructive";
    const itemClassName = cn(action.hint && "items-start [&>svg]:mt-0.5");
    const leading: ReactNode =
      action.icon ?? (menuHasIcons ? <span aria-hidden className="size-4 shrink-0" /> : null);

    if (action.href) {
      return (
        <DropdownMenuItem
          key={action.id}
          asChild
          disabled={action.disabled}
          variant={destructive ? "destructive" : "default"}
          className={itemClassName}
        >
          <Link href={action.href} className={cn("flex", action.hint ? "items-start" : "items-center")}>
            {leading}
            {renderMenuLabel(action)}
          </Link>
        </DropdownMenuItem>
      );
    }
    return (
      <DropdownMenuItem
        key={action.id}
        onClick={action.onClick}
        disabled={action.disabled}
        variant={destructive ? "destructive" : "default"}
        className={itemClassName}
      >
        {leading}
        {renderMenuLabel(action)}
      </DropdownMenuItem>
    );
  };

  // Groups split by hairlines: where it goes (links), what it does, then the destructive one alone at the end.
  const renderMenuGroups = (list: DataTableAction[]) => {
    const normal = list.filter((a) => a.variant !== "destructive");
    const destructive = list.filter((a) => a.variant === "destructive");
    // Icons line up over the items the menu actually draws (the next step is not one of them).
    const menuHasIcons = list.some((action) => action.icon);
    const groups = [
      normal.filter((a) => a.href),
      normal.filter((a) => !a.href),
      destructive,
    ].filter((group) => group.length > 0);

    return groups.map((group, index) => (
      <Fragment key={index}>
        {index > 0 && <DropdownMenuSeparator />}
        {group.map((action) => renderMenuItem(action, menuHasIcons))}
      </Fragment>
    ));
  };

  if (variant === "split") {
    const [primaryAction, ...menuActions] = actions;
    if (!primaryAction) return null;

    const primaryClassName = cn(
      "inline-flex h-8 min-w-[54px] items-center justify-center px-3 text-small font-medium text-foreground transition-colors hover:bg-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-soft disabled:pointer-events-none disabled:opacity-50",
      primaryAction.disabled && "pointer-events-none opacity-50",
      primaryAction.className,
    );

    const primary = primaryAction.href ? (
      <Link
        href={primaryAction.href}
        className={primaryClassName}
        aria-disabled={primaryAction.disabled}
        tabIndex={primaryAction.disabled ? -1 : undefined}
      >
        {primaryAction.label}
      </Link>
    ) : (
      <button
        type="button"
        className={primaryClassName}
        onClick={primaryAction.onClick}
        disabled={primaryAction.disabled}
      >
        {primaryAction.label}
      </button>
    );

    return (
      <div className="inline-flex h-8 items-stretch overflow-hidden rounded-control border border-border bg-card shadow-e1">
        {primary}
        {menuActions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t("openMenu")}
                className="inline-flex size-8 items-center justify-center border-s border-border text-foreground transition-colors hover:bg-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-soft"
              >
                <Ellipsis className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="w-max min-w-40 max-w-60">
              {renderMenuGroups(menuActions)}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  }

  // Default (B4): the row's next step as a small ghost text button, always there, and the ⋯ menu with every other
  // action, always there too (no hover reveal: an invisible control is not one). A coarse pointer gets 44 px targets.
  const nextAction = actions.find((action) => action.next);
  const menuActions = actions.filter((action) => action !== nextAction);
  const movesNext = nextInMenuOnPhone && Boolean(nextAction);

  return (
    <div className="flex items-center justify-end gap-1">
      {nextAction ? (
        <Button
          variant="ghost"
          size="sm"
          asChild={Boolean(nextAction.href)}
          onClick={nextAction.href ? undefined : nextAction.onClick}
          disabled={nextAction.href ? undefined : nextAction.disabled}
          className={cn("h-8 whitespace-nowrap px-2.5 text-ink-2 hover:text-foreground [@media(pointer:coarse)]:h-11", nextAction.className, movesNext && "max-sm:hidden")}
        >
          {nextAction.href ? (
            <Link
              href={nextAction.href}
              aria-disabled={nextAction.disabled}
              tabIndex={nextAction.disabled ? -1 : undefined}
              className="aria-disabled:pointer-events-none aria-disabled:opacity-40"
            >
              {nextAction.label}
            </Link>
          ) : (
            nextAction.label
          )}
        </Button>
      ) : null}

      {(menuActions.length > 0 || movesNext) && (
        <DropdownMenu onOpenChange={(open) => open && movesNext && setNextInMenu(onPhone())}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label={t("openMenu")}
              className={cn(
                "size-8 text-ink-2 data-[state=open]:bg-muted data-[state=open]:text-foreground [@media(pointer:coarse)]:size-11",
                menuActions.length === 0 && "hidden max-sm:inline-flex",
              )}
            >
              <Ellipsis className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-max min-w-44 max-w-64">
            {renderMenuGroups(nextInMenu ? actions : menuActions)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
