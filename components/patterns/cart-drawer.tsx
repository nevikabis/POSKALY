"use client";

import * as React from "react";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { Button, PlainButton } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { WarningBanner } from "@/components/ui/warning-banner";
import { AppImage } from "@/components/ui/app-image";
import { QuantityStepper } from "./quantity-stepper";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

export interface CartLine {
  id: string;
  name: string;
  /** SKU or pack. */
  meta?: string;
  imageUrl?: string;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
  /** At most one note under a line. */
  note?: { kind: "tier" | "stock" | "price"; text: string; action?: { label: string; onClick: () => void } };
}

export interface CartTotals {
  subtotal: string;
  discount?: string;
  tax?: string;
  /** Absent: "Worked out at checkout". */
  delivery?: string;
  total: string;
}

/** K9 CartButton: the cart icon with the count, in the K16 header. */
export function CartButton({ count, onClick, label }: { count: number; onClick: () => void; label?: string }) {
  const k = useKitText();
  return (
    <PlainButton
      type="button"
      data-slot="cart-button"
      aria-label={`${label ?? k("cart.title")} (${count})`}
      onClick={onClick}
      className="relative inline-flex size-10 items-center justify-center rounded-full text-ink-2 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
    >
      <ShoppingCart className="size-5" aria-hidden />
      {count > 0 ? <span className="absolute -end-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-action px-1 text-micro font-semibold tabular-nums text-action-foreground">{count}</span> : null}
    </PlainButton>
  );
}

/** K9 CartDrawer: lines, quantities, server totals, credit and checkout, for the B2B and customer portals. */
export function CartDrawer({
  open,
  onOpenChange,
  lines,
  totals,
  credit,
  context,
  fields,
  primary,
  onQuantity,
  onRemove,
  onKeepShopping,
  updating = false,
  error,
  empty,
  state = "ready",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lines: CartLine[];
  totals: CartTotals;
  /** B2B: "Credit available Br 120,000.00", and `overBy` when the order is over it. */
  credit?: { available: string; overBy?: string };
  /** "Ordering for Acme Ltd · Head office" with a Change link. */
  context?: { text: string; onChange?: () => void };
  /** B2B fields: the PO number and a note. */
  fields?: { po: string; note: string; onChange: (next: { po: string; note: string }) => void };
  primary: { label: string; onClick: () => void; disabledReason?: string };
  onQuantity: (id: string, quantity: number) => void;
  onRemove: (id: string) => void;
  onKeepShopping?: () => void;
  updating?: boolean;
  /** A checkout error: a danger banner above the footer, lines kept. */
  error?: string;
  /** Shown instead of the lines when the cart is empty (the page's "Browse products" button). */
  empty?: React.ReactNode;
  state?: PatternState;
}) {
  const k = useKitText();
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const isEmpty = state === "ready" && lines.length === 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-slot="cart-drawer"
        showCloseButton={false}
        className="w-full gap-0 max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:h-[92vh] max-sm:rounded-t-sheet sm:max-w-[480px]"
      >
        <SheetHeader className="space-y-1 border-b border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <SheetTitle>{k("cart.title")}</SheetTitle>
              <span className="text-small text-ink-3">{k("cart.items", { n: count })}</span>
            </div>
            <IconButton label={k("cart.close")} onClick={() => onOpenChange(false)}>
              <X aria-hidden />
            </IconButton>
          </div>
          <SheetDescription className={context ? "flex items-center gap-2" : "sr-only"}>
            {context ? (
              <>
                {context.text}
                {context.onChange ? (
                  <Button variant="link" onClick={context.onChange}>
                    {k("cart.change")}
                  </Button>
                ) : null}
              </>
            ) : (
              k("cart.title")
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          {state === "loading" ? (
            <div className="space-y-4 p-4" aria-busy>
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex gap-3">
                  <Skeleton className="size-12 rounded-lg" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              ))}
            </div>
          ) : isEmpty ? (
            <div className="p-8 text-center">{empty ?? <p className="text-small text-ink-3">{k("cart.empty")}</p>}</div>
          ) : (
            <>
              <ul className="divide-y divide-border">
                {lines.map((line) => (
                  <li
                    key={line.id}
                    tabIndex={-1}
                    onKeyDown={(event) => {
                      if (event.key === "Delete" && event.target === event.currentTarget) onRemove(line.id);
                    }}
                    className="space-y-2 px-4 py-3 outline-none"
                  >
                    <div className="flex items-start gap-3">
                      <div className="relative size-12 shrink-0 overflow-hidden rounded-lg bg-subtle">{line.imageUrl ? <AppImage src={line.imageUrl} alt="" fill sizes="48px" className="object-cover" /> : null}</div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body font-medium">{line.name}</p>
                        {line.meta ? <p className="text-caption text-ink-3">{line.meta}</p> : null}
                        <p className="text-caption tabular-nums text-ink-2">{line.unitPrice}</p>
                      </div>
                      <IconButton label={k("cart.remove")} size="sm" onClick={() => onRemove(line.id)}>
                        <X aria-hidden />
                      </IconButton>
                    </div>
                    <div className="flex items-center justify-between gap-3 ps-15">
                      <QuantityStepper value={line.quantity} min={1} removable onRemove={() => onRemove(line.id)} onChange={(next) => onQuantity(line.id, next)} label={line.name} />
                      <span className={cn("text-body font-semibold tabular-nums", updating && "animate-pulse motion-reduce:animate-none")}>{line.lineTotal}</span>
                    </div>
                    {line.note ? (
                      <p className={cn("ps-15 text-caption", line.note.kind === "tier" ? "text-status-info-ink" : "text-status-warning-ink")}>
                        {line.note.text}{" "}
                        {line.note.action ? (
                          <Button variant="link" onClick={line.note.action.onClick}>
                            {line.note.action.label}
                          </Button>
                        ) : null}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
              {fields ? (
                <div className="space-y-3 border-t border-border p-4">
                  <label className="block text-small font-medium">
                    {k("cart.po")} <span className="font-normal text-ink-3">({k("cart.optional")})</span>
                    <Input className="mt-1" value={fields.po} onChange={(event) => fields.onChange({ po: event.target.value, note: fields.note })} />
                  </label>
                  <label className="block text-small font-medium">
                    {k("cart.note")}
                    <Textarea className="mt-1" rows={2} value={fields.note} onChange={(event) => fields.onChange({ po: fields.po, note: event.target.value })} />
                  </label>
                </div>
              ) : null}
            </>
          )}
        </div>

        {!isEmpty && state !== "loading" ? (
          <footer className="space-y-3 border-t border-border bg-subtle p-4">
            {error ? (
              <div role="alert" className="rounded-lg border border-status-danger-line bg-status-danger-soft p-3 text-small text-status-danger-ink">
                {error}
              </div>
            ) : null}
            <dl className={cn("space-y-1 text-small", updating && "animate-pulse motion-reduce:animate-none")} aria-busy={updating}>
              <Row label={k("cart.subtotal")} value={totals.subtotal} />
              {totals.discount ? <Row label={k("cart.discount")} value={totals.discount} /> : null}
              {totals.tax ? <Row label={k("cart.tax")} value={totals.tax} /> : null}
              <Row label={k("cart.delivery")} value={totals.delivery ?? k("cart.deliveryLater")} muted={!totals.delivery} />
              <div className="flex items-baseline justify-between border-t border-border pt-2">
                <dt className="text-body font-medium">{k("cart.total")}</dt>
                <dd className="text-figure-m tabular-nums">{totals.total}</dd>
              </div>
            </dl>
            {credit ? (
              <div className="space-y-2">
                <p className="flex justify-between text-small">
                  <span className="text-ink-2">{k("cart.creditAvailable")}</span>
                  <span className="tabular-nums">{credit.available}</span>
                </p>
                {credit.overBy ? <WarningBanner>{k("cart.overCredit", { amount: credit.overBy })}</WarningBanner> : null}
              </div>
            ) : null}
            {primary.disabledReason ? (
              <p className="text-small text-ink-2">{primary.disabledReason}</p>
            ) : (
              <Button size="lg" className="w-full" disabled={updating} onClick={primary.onClick}>
                {updating ? k("cart.updating") : primary.label}
              </Button>
            )}
            {onKeepShopping ? (
              <Button variant="ghost" className="w-full" onClick={onKeepShopping}>
                {k("cart.keepShopping")}
              </Button>
            ) : null}
          </footer>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex justify-between">
      <dt className="text-ink-2">{label}</dt>
      <dd className={cn("tabular-nums", muted && "text-ink-3")}>{value}</dd>
    </div>
  );
}
