"use client";

import * as React from "react";
import { Bookmark } from "@/components/icons/i/bookmark";
import { CreditCard } from "@/components/icons/i/credit-card";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface CartFootProps {
  /** "5 items · 5 units". */
  summary: string;
  /** The sale's subtotal as written (struck and discounted when lines have discounts). Absent when it is the total below: a figure is never written twice. */
  subtotal?: React.ReactNode;
  /** Clear sale: empties the sale at once with an Undo (D-21); absent when the cart is empty. */
  onClear?: () => void;
  clearLabel: string;
  /** Coupon, discount and tax lines, each its own row (they appear only when present); the till builds them. */
  lines?: React.ReactNode;
  totalLabel: string;
  total: string;
  /** A register that cannot sell, an exchange credit: banners over the actions. */
  notices?: React.ReactNode;
  /** The one row of actions: `CounterFootActions` (Hold, Discount, Checkout) or `TabFootActions` (Review order, Send to kitchen). */
  actions: React.ReactNode;
  /** The restaurant counter's "Send to a table", under the row. */
  below?: React.ReactNode;
}

const KEY_HINT = "pointer-coarse:hidden absolute end-1.5 top-1 rounded border border-border bg-muted/60 px-1 font-mono text-micro text-ink-2";

/**
 * The cart's foot (COUNTER-2 §4.3), fixed under the lines: the count and Clear sale on one line with the subtotal, the lines
 * that appear only when present (coupon, discount, tax), "Total due" with the amount in the big figure (no boxed card, D-6),
 * and one row of actions as the phone has it: Hold or Resume (F4), Discount (F3) and the one lime Checkout (F9, twice as
 * wide). About 200 high with no extra lines, so the lines area keeps the rest.
 */
export function CartFoot({ summary, subtotal, onClear, clearLabel, lines, totalLabel, total, notices, actions, below }: CartFootProps) {
  return (
    <div className="@container shrink-0 space-y-3 border-t border-border bg-popover p-4" data-cart-foot="">
      <div className="flex items-center gap-2 text-body">
        <span className="min-w-0 truncate text-ink-2">{summary}</span>
        {onClear ? (
          // Quiet: the danger family only on hover. 36 high with a 44 hit area.
          <Button type="button" variant="quiet" className="relative h-9 shrink-0 gap-1.5 rounded-full px-3 text-small after:absolute after:-inset-1 after:content-[''] hover:bg-status-danger-soft hover:text-status-danger-ink" onClick={onClear} data-cart-clear="">
            <Trash2 aria-hidden className="size-4" />
            {clearLabel}
          </Button>
        ) : null}
        {subtotal ? <span className="ms-auto shrink-0 font-semibold tabular-nums">{subtotal}</span> : null}
      </div>
      {lines}
      <div className="flex items-baseline justify-between gap-3">
        <span className="shrink-0 text-body font-semibold text-ink-2">{totalLabel}</span>
        <span className="min-w-0 truncate text-figure-xl tabular-nums" data-cart-total="">
          {total}
        </span>
      </div>
      {notices}
      {actions}
      {below}
    </div>
  );
}

/** Hold or Resume (F4), Discount (F3) and the one lime Checkout (F9, twice as wide): the Counter's row of actions, 56 high. */
export function CounterFootActions({
  hold,
  discount,
  checkout,
  checkoutRef,
}: {
  /**
   * Hold with items in the sale, Resume (the held list) with none. `disabled`: nothing to hold or resume: the button looks off
   * (`aria-disabled`) but stays pressable, and its `onClick` says why (a toast), as a native `title` is not seen on a touch screen.
   */
  hold: { label: string; /** Held sales, shown as a count badge. */ count: number; disabled: boolean; onClick: () => void; title: string };
  discount: { label: string; active: boolean; disabled: boolean; onClick: () => void };
  checkout: { label: string; disabled: boolean; onClick: () => void; title?: string };
  /** Focus goes to Checkout once a held sale is resumed. */
  checkoutRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <div className="grid h-14 grid-cols-[1fr_1fr_2fr] gap-2">
      <Button
        type="button"
        variant="secondary"
        aria-disabled={hold.disabled || undefined}
        onClick={hold.onClick}
        // No aria-label: the button's name is what it shows ("Hold F4", "Resume 2 F4"), which a speech-control user can say (WCAG 2.5.3).
        title={hold.title}
        className={cn("relative h-full gap-1 rounded-xl px-1 text-body font-semibold", hold.count > 0 && "text-status-warning-ink", hold.disabled && "text-disabled")}
        data-cart-hold=""
      >
        <Bookmark aria-hidden className="hidden size-4 @min-[380px]:block" />
        <span className="truncate">{hold.label}</span>
        {hold.count > 0 ? <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-status-warning px-1.5 text-caption font-bold text-white">{hold.count}</span> : null}
        <kbd className={KEY_HINT}>F4</kbd>
      </Button>
      <Button type="button" variant="secondary" disabled={discount.disabled} onClick={discount.onClick} className={cn("relative h-full rounded-xl px-1 text-body font-semibold", discount.active && "border-action bg-action-soft text-action-ink")} data-cart-discount="">
        <span className="truncate">{discount.label}</span>
        <kbd className={KEY_HINT}>F3</kbd>
      </Button>
      <Button
        ref={checkoutRef}
        type="button"
        variant="primary"
        disabled={checkout.disabled}
        title={checkout.title}
        onClick={checkout.onClick}
        // The accent's own words (dark on a lime, white on a deep colour), never a fixed white (owner, 26 Nov).
        className="relative h-full gap-2 rounded-xl bg-action text-body font-semibold text-action-foreground hover:bg-action-hover active:bg-action-pressed"
        data-cart-checkout=""
      >
        <CreditCard aria-hidden className="size-5" />
        {checkout.label}
        <kbd className="pointer-coarse:hidden absolute end-1.5 top-1 rounded border border-current/40 bg-current/10 px-1 font-mono text-micro">F9</kbd>
      </Button>
    </div>
  );
}

/** A restaurant tab's Add items: Review order beside the one Send to kitchen (F9, twice as wide), 56 high. */
export function TabFootActions({
  review,
  send,
}: {
  review: { label: string; onClick: () => void };
  send: { label: string; disabled: boolean; loading: boolean; onClick: () => void; title: string };
}) {
  return (
    <div className="grid h-14 grid-cols-[1fr_2fr] gap-2">
      <Button type="button" variant="secondary" onClick={review.onClick} className="h-full rounded-xl text-body font-semibold" data-rt-review="">
        {review.label}
      </Button>
      {/* No aria-label: the name is what it shows ("Send 3 F9"); the full words ride in the title, which a reader gets as the description. */}
      <Button type="button" variant="strong" disabled={send.disabled} loading={send.loading} title={send.title} onClick={send.onClick} className="relative h-full min-w-0 gap-2 rounded-xl text-body font-semibold" data-tab-send="">
        <span className="truncate">{send.label}</span>
        <kbd className="pointer-coarse:hidden absolute end-1.5 top-1 rounded border border-current/40 bg-current/10 px-1 font-mono text-micro">F9</kbd>
      </Button>
    </div>
  );
}

/** W5-T1: a restaurant tab's review: back to Add items beside the one Checkout (F9, twice as wide), which pays the tab, 56 high. */
export function TabPayFootActions({
  addItems,
  checkout,
  checkoutRef,
}: {
  addItems: { label: string; onClick: () => void };
  checkout: { label: string; disabled: boolean; onClick: () => void; title?: string };
  checkoutRef?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <div className="grid h-14 grid-cols-[1fr_2fr] gap-2">
      <Button type="button" variant="secondary" onClick={addItems.onClick} className="h-full rounded-xl text-body font-semibold" data-tab-add-items="">
        {addItems.label}
      </Button>
      <Button
        ref={checkoutRef}
        type="button"
        variant="primary"
        disabled={checkout.disabled}
        title={checkout.title}
        onClick={checkout.onClick}
        className="relative h-full gap-2 rounded-xl bg-action text-body font-semibold text-action-foreground hover:bg-action-hover active:bg-action-pressed"
        data-cart-checkout=""
        data-tab-pay=""
      >
        <CreditCard aria-hidden className="size-5" />
        {checkout.label}
        <kbd className="pointer-coarse:hidden absolute end-1.5 top-1 rounded border border-current/40 bg-current/10 px-1 font-mono text-micro">F9</kbd>
      </Button>
    </div>
  );
}
