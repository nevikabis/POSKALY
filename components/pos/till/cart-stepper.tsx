"use client";

import * as React from "react";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** What the stepper's controls are called: the caller words them (the product's name goes in "Remove Chicken Wings"). */
export interface CartStepperLabels {
  less: string;
  more: string;
  remove: string;
  /** The quantity button's tooltip ("Type a quantity"). */
  quantity?: string;
}

export interface CartStepperProps {
  /** The quantity as the till writes it ("2", "1.5"). */
  qtyText: string;
  /** One or less: the minus becomes a trash that takes the line off (the sale's own rule at the last unit). */
  atOne: boolean;
  onMinus: () => void;
  onPlus: () => void;
  /** Tapping the quantity opens the quantity dialog; absent, the quantity is text. */
  onQty?: () => void;
  labels: CartStepperLabels;
  /**
   * `row`: the cart line's pill (40 high, in `bg-muted`). `card`: the product card's, on the picture's bottom edge (`bg-popover shadow-e2`);
   * it sizes itself by the card's own width (a container query): 40 high from 168 wide, 36 from 120, and 28 under 120 (a card at the
   * 96 px minimum has 84 px for it: three controls of 28). All three parts show at every size. Every size has a hit area round it (D-32).
   */
  variant?: "row" | "card";
  disabled?: boolean;
  /** Only the minus waits (a tapped line the server has not answered yet has nothing to change). */
  minusDisabled?: boolean;
  /** Only the plus waits (a limit is reached: the guest pages' 20 of one line). */
  plusDisabled?: boolean;
  className?: string;
}

/** 44 px hit area around a control that draws smaller (D-32). */
const HIT = "after:absolute after:-inset-0.5 after:content-['']";

/**
 * The quantity pill (COUNTER-2 §4.1): − quantity +, shared by the cart line, the product card and the product row (D-23). At
 * the last unit the minus is a trash in the danger ink, named "Remove <name>". Neutral: no coloured plus.
 */
export function CartStepper({ qtyText, atOne, onMinus, onPlus, onQty, labels, variant = "row", disabled = false, minusDisabled = false, plusDisabled = false, className }: CartStepperProps) {
  const card = variant === "card";
  // The card's controls follow the card's own width (the container queries of product-card.tsx), the row's are 40.
  const control = card ? "size-7 @min-[120px]:size-9 @min-[168px]:size-10" : "size-10";
  const shell = card ? "h-7 bg-popover shadow-e2 @min-[120px]:h-9 @min-[168px]:h-10" : "h-10 bg-muted";
  const qtyClass = cn("text-center font-bold tabular-nums", card ? "min-w-7 px-0.5 text-small @min-[120px]:min-w-8 @min-[120px]:px-1 @min-[120px]:text-body" : "min-w-8 px-1 text-body");
  const minus = (
    <Button
      type="button"
      variant="quiet"
      size="icon"
      disabled={disabled || minusDisabled}
      aria-label={atOne ? labels.remove : labels.less}
      title={atOne ? labels.remove : labels.less}
      onClick={onMinus}
      className={cn(control, HIT, "rounded-full", atOne && "text-status-danger-ink hover:bg-status-danger-soft hover:text-status-danger-ink")}
      data-stepper-minus=""
    >
      {atOne ? <Trash2 aria-hidden className="size-4" /> : <Minus aria-hidden className="size-4" />}
    </Button>
  );
  const quantity = onQty ? (
    <Button type="button" variant="quiet" size="sm" disabled={disabled} title={labels.quantity} onClick={onQty} className={cn(qtyClass, "h-full rounded-full")} data-stepper-qty="">
      {qtyText}
    </Button>
  ) : (
    <span className={qtyClass} data-stepper-qty="">
      {qtyText}
    </span>
  );
  return (
    // A press on the stepper is the stepper's: it must not start the card's hold or its swipe.
    <div role="group" className={cn("inline-flex shrink-0 items-center rounded-full", shell, className)} onPointerDown={(event) => event.stopPropagation()}>
      {minus}
      {quantity}
      <Button type="button" variant="quiet" size="icon" disabled={disabled || plusDisabled} aria-label={labels.more} title={labels.more} onClick={onPlus} className={cn(control, HIT, "rounded-full")} data-stepper-plus="">
        <Plus aria-hidden className="size-4" />
      </Button>
    </div>
  );
}
