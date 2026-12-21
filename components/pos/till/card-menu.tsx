"use client";

import * as React from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** One row of the card menu: an icon, a word, and what it does. */
export interface CardMenuItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  /** Remove is the danger family. */
  tone?: "danger";
  disabled?: boolean;
  /** Why it is disabled ("Favourites change when you are online"). */
  title?: string;
}

/**
 * The card's menu (COUNTER-2 §4.7), the non-gesture route to what the hold does (D-37): right-click, the Context Menu key,
 * Shift+F10, and a touch hold let go without moving. It opens from the card it sits in (an invisible anchor over it); the
 * card owns `open`. Rows are 44 high (IN49: each row an icon and a word).
 */
export function CardMenu({
  open,
  onOpenChange,
  items,
  label,
  header,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly CardMenuItem[];
  /** The menu's accessible name (the product's). */
  label: string;
  /** Over the rows: the line's name and its SKU. */
  header?: React.ReactNode;
  /** Focus goes back to the card (Esc, a choice that opens nothing): not when a dialog is open, whose own field has the focus. */
  onClosed?: () => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute inset-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="center"
        aria-label={label}
        // 320 at most: a long heading wraps inside it (two lines, then cut) instead of widening the menu.
        className="min-w-56 max-w-80 rounded-panel"
        onCloseAutoFocus={(event) => {
          if (!onClosed) return;
          event.preventDefault();
          // A choice that opened a dialog (Change price): the card must not take the focus back. The menu's own focus trap pulled it off the
          // dialog's field while it closed, so the dialog's first field gets it.
          const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
          if (dialog) return void dialog.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select")?.focus();
          onClosed();
        }}
      >
        {header ? <DropdownMenuLabel className="whitespace-normal break-words px-3 py-2 text-small font-normal text-ink-2">{header}</DropdownMenuLabel> : null}
        {items.map((item) => (
          <DropdownMenuItem
            key={item.id}
            variant={item.tone === "danger" ? "destructive" : "default"}
            disabled={item.disabled}
            title={item.title}
            className="h-11 gap-3 rounded-xl px-3 text-body"
            onSelect={item.onSelect}
            data-card-menu-item={item.id}
          >
            {item.icon}
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
