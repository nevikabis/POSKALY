"use client";

import type { ReactNode } from "react";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";

export interface DataTableBulkBarAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void | Promise<void>;
  /** `destructive` goes last and is drawn as the quiet red button. */
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
  disabled?: boolean;
}

interface DataTableBulkBarProps {
  /** How many rows are chosen; the bar is not drawn for 0. */
  count: number;
  /** The written count ("3 selected"); the caller translates it. */
  label?: ReactNode;
  actions: DataTableBulkBarAction[];
  /** Clears the choice (the ✕). */
  onClear: () => void;
  /** The ✕'s accessible name ("Clear selection"). */
  clearLabel: string;
  className?: string;
}

/**
 * The floating bar of a chosen set of rows (DESIGN 4.6, Miro M14; TABLES, owner 26 Nov, ref table-20): a raised card
 * pill at the bottom centre, "3 selected", the actions as small icon-and-word buttons, the destructive one last as an
 * icon button in danger ink, and a ✕ that clears.
 */
export function DataTableBulkBar({
  count,
  label,
  actions,
  onClear,
  clearLabel,
  className,
}: DataTableBulkBarProps) {
  if (count <= 0) return null;

  const ordered = [
    ...actions.filter((action) => action.variant !== "destructive"),
    ...actions.filter((action) => action.variant === "destructive"),
  ];

  return (
    <div
      role="toolbar"
      aria-label={typeof label === "string" ? label : undefined}
      data-slot="bulk-bar"
      className={cn(
        "fixed inset-x-0 bottom-6 z-30 mx-auto flex w-max max-w-[min(720px,calc(100%-2rem))] items-center gap-2 rounded-button border border-border bg-card py-1.5 ps-4 pe-1.5 text-card-foreground shadow-e3 animate-in fade-in-0 slide-in-from-bottom-2",
        className,
      )}
    >
      <span aria-live="polite" className="shrink-0 whitespace-nowrap text-small font-medium tabular-nums text-foreground">
        {label ?? count}
      </span>
      <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {ordered.map((action) => {
          const destructive = action.variant === "destructive";
          if (destructive) {
            return (
              <IconButton
                key={action.id}
                label={action.label}
                size="sm"
                variant="destructive-quiet"
                disabled={action.disabled}
                onClick={() => void action.onClick()}
              >
                {action.icon ?? <Trash2 />}
              </IconButton>
            );
          }
          return (
            <Button
              key={action.id}
              type="button"
              size="sm"
              variant="secondary"
              className="rounded-button"
              disabled={action.disabled}
              onClick={() => void action.onClick()}
            >
              {action.icon}
              {action.label}
            </Button>
          );
        })}
      </div>
      <IconButton label={clearLabel} size="sm" onClick={onClear} className="shrink-0">
        <X />
      </IconButton>
    </div>
  );
}
