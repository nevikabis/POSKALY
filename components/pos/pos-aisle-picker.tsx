"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";

interface POSAislePickerProps {
  /** The category, Favourites or the search the products answer. */
  headerLabel: string;
  headerCount: number;
  isLoading: boolean;
  /** The terminal's empty or loading state, shown in place of the products. */
  empty: React.ReactNode;
  /** Drawn under the products (the terminal's load-more mark). */
  footer?: React.ReactNode;
  onClose: () => void;
  /** Beside the close button: what the sale behind would offer, which the picker covers (an empty sale's Resume N held). */
  headerAction?: React.ReactNode;
  /** The products: the same cards or the same rows as the grid and the list (components/pos/till), 4 to 6 in a row or the list. */
  children: React.ReactNode;
}

/**
 * The Aisle layout's product drop-down (lib/pos/till-layout.ts): Aisle has
 * no grid, so a category picked on the rail or the strip, or a search typed
 * in the toolbar, drops its products over the sale. It stays down while the
 * cashier picks several; Escape or the close button puts it away. The
 * terminal places it under the category strip, and it reads as that strip's
 * card grown downwards to the foot of the pane, as the other layouts' grid. Its products are the till's
 * own cards and rows (COUNTER-2 §2), so the hold, the menu and the stepper work here too.
 */
export function POSAislePicker({ headerLabel, headerCount, isLoading, empty, footer, onClose, headerAction, children }: POSAislePickerProps) {
  const tp = useTranslations("pos");

  // Escape belongs to an open dialog first (a variant to choose, a request to send).
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="absolute inset-0 z-20 flex flex-col">
      <button type="button" tabIndex={-1} aria-hidden onClick={onClose} className="absolute inset-0 cursor-default bg-foreground/5 backdrop-blur-[1px]" />
      {/* The strip's card grown downwards, not a second card: flush with its edges, under a rule.
          Down to the foot of the pane, as the other layouts' grid is, whatever it holds: a category
          with two products opens as far as one with two hundred (which scroll inside) or none. */}
      <section
        aria-label={headerLabel}
        className="relative flex h-full min-h-0 flex-col overflow-hidden border-t border-border/60 bg-popover animate-in fade-in slide-in-from-top-1 duration-150"
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-popover py-2 pe-2 ps-4 text-body">
          <span className="truncate font-semibold text-foreground">{headerLabel}</span>
          <span className="shrink-0 text-ink-2">· {tp("itemCount", { count: headerCount })}</span>
          {headerAction ? <span className="ms-auto flex shrink-0 items-center">{headerAction}</span> : null}
          <button
            type="button"
            onClick={onClose}
            aria-label={tp("aisle.closeProducts")}
            title={tp("aisle.closeProducts")}
            className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl text-foreground transition-colors hover:bg-muted active:bg-muted", !headerAction && "ms-auto")}
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain bg-muted/50 [scrollbar-gutter:stable] transition-opacity", isLoading && "pointer-events-none opacity-50")}>
          {empty ?? children}
          {empty ? null : footer}
        </div>
      </section>
    </div>
  );
}
