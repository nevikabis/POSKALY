"use client";

import * as React from "react";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { CardMenu, type CardMenuItem } from "@/components/pos/till/card-menu";
import { CartStepper, type CartStepperLabels } from "@/components/pos/till/cart-stepper";
import { ProductPicture } from "@/components/pos/till/product-picture";
import { useSwipeToRemove } from "@/components/pos/till/use-swipe-to-remove";
import type { CategoryColorKey } from "@/lib/catalog/category-colors";
import { cn } from "@/lib/utils";

/** One thing the caption says: "Large", "2 × ৳450", "−10%", a note. Joined in order with " · ". */
export interface CartCaptionPart {
  key: string;
  text: string;
  /** A discount reads in the success ink. */
  tone?: "success";
}

export interface CartLineRowProps {
  /** The line's id: the row's hook (`data-cart-line`). */
  id: string;
  name: string;
  /** The line's amount, formatted. */
  amount: string;
  image?: string | null;
  tone?: CategoryColorKey | null;
  /** Variant, options, "2 × ৳450" when the quantity is not 1, the discount, the note: one line (two when `wide`). */
  caption?: readonly CartCaptionPart[];
  /** What a line may carry beyond that (a combo's badge, the pack picker, a package's use), under the caption; absent for most. */
  extras?: React.ReactNode;
  qtyText: string;
  /** One or less: the stepper's minus is the trash. */
  atOne: boolean;
  onMinus: () => void;
  onPlus: () => void;
  /** Opens the quantity dialog; absent, the quantity is text (a restaurant tab's line, whose writes go through the server). */
  onQty?: () => void;
  /** Takes the line off: Delete, and a swipe. */
  onRemove: () => void;
  stepperLabels: CartStepperLabels;
  /** The line menu: change price, line discount, note, remove (each keeps its own permission gate). */
  menu: readonly CardMenuItem[];
  menuLabel: string;
  /** The SKU, in the menu's header (it left the row). */
  sku?: string;
  /** Aisle's centre and Add items: 72 tall, a 48 picture, the name never cut, a caption of two lines. */
  wide?: boolean;
  /** A line just added: it fades in and rises 8 px, and the list brings it into view. */
  fresh?: boolean;
  /** A write is running: the controls wait. */
  busy?: boolean;
  className?: string;
}

/**
 * Under 1100 px the till's cart is 360 px or a sheet: name, options, stepper and amount cannot share one line. The face turns
 * into two: the picture beside the name and caption, then the stepper with the amount at its end. The amount stays inside the
 * line's body button (one element, one tap target) and is set at the end of the second line; the body reserves that line's height.
 */
const TWO_LINES = {
  face: "max-[1100px]:grid max-[1100px]:grid-cols-[auto_minmax(0,1fr)] max-[1100px]:items-start max-[1100px]:gap-x-3",
  picture: "max-[1100px]:col-start-1 max-[1100px]:row-span-2 max-[1100px]:row-start-1",
  body: "max-[1100px]:relative max-[1100px]:col-start-2 max-[1100px]:row-span-2 max-[1100px]:row-start-1 max-[1100px]:pb-11",
  amount: "max-[1100px]:absolute max-[1100px]:bottom-2.5 max-[1100px]:end-0",
  stepper: "max-[1100px]:relative max-[1100px]:z-10 max-[1100px]:col-start-2 max-[1100px]:row-start-2 max-[1100px]:self-end max-[1100px]:justify-self-start",
};

/**
 * The cart line (COUNTER-2 §4.1), in the phone's shape: a picture, the name and the amount under it, one quiet caption, and a
 * quantity pill at the end. Its four icon buttons are gone: a tap on the body, Enter on the focused row or a right-click opens
 * the line menu. On a focused row + and − change the quantity and Delete takes it off. A swipe toward the end on touch removes
 * it. The caller turns its own lines (the sale's, a restaurant tab's) into these few props, so one row serves both (D-23).
 */
export function CartLineRow({ id, name, amount, image, tone, caption, extras, qtyText, atOne, onMinus, onPlus, onQty, onRemove, stepperLabels, menu, menuLabel, sku, wide = false, fresh = false, busy = false, className }: CartLineRowProps) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const rowRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLButtonElement>(null);
  const swipe = useSwipeToRemove({ enabled: !busy, onRemove });

  // A line just added is brought into view, never one the list merely redraws.
  React.useEffect(() => {
    if (fresh) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [fresh]);

  const captionText = (caption ?? []).map((part) => part.text).join(" · ");
  const picture = wide ? 48 : 40;

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    // The line menu is portaled out of the row but its events still bubble to it in React's tree: only the row's own DOM acts.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (busy || event.altKey || event.ctrlKey || event.metaKey) return;
    // The row's own keys act on this row, not on the sale's last line (the till's global keys): stop them here.
    const own = (stop: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    if (event.key === "Delete") own(onRemove);
    else if (event.key === "+" || event.key === "=") own(onPlus);
    else if (event.key === "-" || event.key === "_") own(onMinus);
  };

  return (
    <div
      ref={rowRef}
      role="listitem"
      className={cn("relative overflow-hidden border-b border-border last:border-b-0", fresh && "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-150 motion-safe:ease-out motion-reduce:animate-in motion-reduce:fade-in", className)}
      data-cart-line={id}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      {/* Behind the face while it is dragged: the red trash a swipe reveals. */}
      <div aria-hidden className={cn("absolute inset-0 flex items-center justify-end bg-status-danger-soft pe-6 text-status-danger-ink", swipe.offset === 0 && "invisible")}>
        <Trash2 className="size-5" />
      </div>
      <div
        className={cn("relative flex touch-pan-y items-center gap-3 bg-popover px-4 py-2", wide ? "min-h-18" : "min-h-16", TWO_LINES.face, !swipe.dragging && "transition-transform duration-150 motion-reduce:transition-none")}
        style={swipe.offset === 0 ? undefined : { transform: `translateX(${swipe.offset}px)` }}
        {...swipe.handlers}
      >
        <span className={cn("block shrink-0 overflow-hidden rounded-tile", wide ? "size-12" : "size-10", TWO_LINES.picture)}>
          <ProductPicture src={image} name={name} tone={tone} pixels={picture * 2} />
        </span>
        <Button
          ref={bodyRef}
          type="button"
          variant={null}
          size={null}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={busy}
          onClick={() => setMenuOpen(true)}
          className={cn("flex min-w-0 flex-1 flex-col items-start justify-center gap-0 whitespace-normal rounded-control py-0.5 text-start font-normal", TWO_LINES.body)}
          data-cart-line-body=""
        >
          <span className={cn("text-body font-semibold text-foreground", wide ? "break-words" : "line-clamp-2")} title={name}>
            {name}
          </span>
          <span className={cn("text-small font-semibold tabular-nums text-foreground", TWO_LINES.amount)}>{amount}</span>
          {caption && caption.length > 0 ? (
            <span className={cn("w-full text-caption text-ink-2", wide ? "line-clamp-2" : "truncate")} title={captionText}>
              {caption.map((part, index) => (
                <React.Fragment key={part.key}>
                  {index > 0 ? " · " : null}
                  <span className={part.tone === "success" ? "text-status-success-ink" : undefined}>{part.text}</span>
                </React.Fragment>
              ))}
            </span>
          ) : null}
        </Button>
        <CartStepper qtyText={qtyText} atOne={atOne} onMinus={onMinus} onPlus={onPlus} onQty={onQty} labels={stepperLabels} disabled={busy} className={TWO_LINES.stepper} />
      </div>
      {extras ? <div className="relative bg-popover px-4 pb-2 ps-[4.5rem] empty:hidden">{extras}</div> : null}
      <CardMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        items={menu}
        label={menuLabel}
        header={
          <>
            <span className="line-clamp-2 block break-words font-semibold text-foreground">{name}</span>
            {sku ? <span className="block truncate font-mono text-caption">{sku}</span> : null}
          </>
        }
        onClosed={() => bodyRef.current?.focus()}
      />
    </div>
  );
}
