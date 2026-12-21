"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ProductRowHead } from "@/components/pos/till/product-row";
import { cn } from "@/lib/utils";

/** What the terminal knows about one product against the cart and the stock policy. */
export interface POSProductTileState {
  totalInCart: number;
  stockIsALimit: boolean;
  isOutOfStock: boolean;
  onSale: boolean;
  /** What the shelf holds here; a combo: how many its parts make (docs/COMBO_PLAN.md §4.5). */
  stock: number;
  /** A combo: sold as its parts. */
  combo?: boolean;
  /** BT port wave 8: a restaurant's item off the menu now (sold out, out of its window, or off this channel). */
  unavailable?: "sold_out" | "off_menu" | "off_channel" | null;
}

interface POSCounterCatalogProps {
  /** The quick keys as a row of up to four cards over the list (the same cards as the grid's). */
  favourites: React.ReactNode[];
  /** How many rows the header announces: the category's count when known, else the rows shown. */
  headerCount: number;
  headerLabel: string;
  /** Drawn at the header's end (the terminal's stock filter). */
  headerTrailing?: React.ReactNode;
  /** The category pills, over everything; given, they stand in for the header (its label, count and trailing). */
  strip?: React.ReactNode;
  isLoading: boolean;
  /** The terminal's empty or loading state, shown in place of the list. */
  empty: React.ReactNode;
  /** Drawn under the list (the terminal's load-more mark). */
  footer?: React.ReactNode;
  /** The letter scroller at the list's end edge (components/pos/till/letter-index.tsx), when there is one. */
  letters?: React.ReactNode;
  /** The product rows (components/pos/till/product-row.tsx, with the code column unless `showCode` is off). */
  children: React.ReactNode;
  /** The code column in the header: off where the codes only repeat the names (till/product-code.ts). */
  showCode?: boolean;
}

/**
 * The till's Counter layout (lib/pos/till-layout.ts), between the toolbar and
 * the cart: the category pills, the quick keys as a row of cards, and the
 * products as a list a cashier reads down: code, name, stock, price. The
 * till's rail lists the categories too. Wide screens only; the terminal falls
 * back to the grid below `lg`. The rows and cards are the till's shared ones
 * (COUNTER-2 §4.4, §4.5); this lays them out.
 */
export function POSCounterCatalog({ favourites, headerCount, headerLabel, headerTrailing, strip, isLoading, empty, footer, letters, children, showCode = true }: POSCounterCatalogProps) {
  const tp = useTranslations("pos");

  return (
    <div className="flex min-h-0 flex-1">
      {/* The category pills, the favourite cards and the list */}
      <div className="flex min-w-0 flex-1 flex-col">
        {strip}
        {strip ? null : (
          <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-card px-4 py-3 text-body">
            <span className="font-semibold text-foreground">{headerLabel}</span>
            <span className="text-ink-2">· {tp("itemCount", { count: headerCount })}</span>
            {headerTrailing ? <div className="ms-auto shrink-0">{headerTrailing}</div> : null}
          </div>
        )}

        <div className="flex min-h-0 flex-1">
        <ScrollArea className="min-h-0 min-w-0 flex-1">
          {empty ?? (
            <div className={cn("space-y-4 p-5 transition-opacity", isLoading && "pointer-events-none opacity-50")}>
              {favourites.length > 0 ? (
                <div className="grid grid-cols-4 gap-4" aria-label={tp("quickKeys.tab")} role="group" data-counter-favourites="">
                  {favourites}
                </div>
              ) : null}
              <div className="@container">
                <div role="list" className="overflow-hidden rounded-panel border border-border bg-card" data-product-list="">
                  <ProductRowHead showCode={showCode} />
                  {children}
                </div>
              </div>
            </div>
          )}
          {empty ? null : footer}
        </ScrollArea>
        {empty ? null : letters}
        </div>
      </div>
    </div>
  );
}
