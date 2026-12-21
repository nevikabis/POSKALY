"use client";

import * as React from "react";
import { LayoutGrid } from "@/components/icons/filled/layout-grid";
import { List } from "@/components/icons/filled/list";
import { Package } from "@/components/icons/i/package";
import { Plus } from "@/components/icons/i/plus";
import { cn } from "@/lib/utils";
import { AppImage } from "@/components/ui/app-image";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WarningBanner } from "@/components/ui/warning-banner";
import { STATUS_CLASSES } from "@/lib/status-registry";
import { QuantityStepper } from "./quantity-stepper";
import { useKitText, type KitT } from "./kit-text";
import type { PatternState } from "./types";

export interface StorefrontItem {
  id: string;
  href: string;
  name: string;
  /** SKU or pack: "Box of 12". */
  meta?: string;
  imageUrl?: string;
  category?: string;
  /** Display strings: a pattern never works out a price. */
  price: string;
  listPrice?: string;
  /** "From Br 95.00 at 50+". */
  tierHint?: string;
  stock: "in" | "low" | "out";
  stockCount?: number;
  /** At most one badge on the picture: "New", "Save 10%". */
  badge?: { label: string; tone: "violet" | "success" };
}

type AddHandler = (item: StorefrontItem, quantity: number) => Promise<void> | void;

interface CardProps {
  item: StorefrontItem;
  onAdd?: AddHandler;
  /** How many of it are already in the cart. */
  inCart?: number;
  canOrder?: boolean;
  pricesHidden?: boolean;
  /** "Your price" (B2B) instead of a plain price. */
  priceLabel?: boolean;
}

const BADGE = {
  violet: "border-status-violet-line bg-status-violet-soft text-status-violet-ink",
  success: "border-status-success-line bg-status-success-soft text-status-success-ink",
} as const;

function StockChip({ item, k }: { item: StorefrontItem; k: KitT }) {
  const family = item.stock === "in" ? "success" : item.stock === "low" ? "warning" : "neutral";
  const word = item.stock === "in" ? k("store.inStock") : item.stock === "low" ? k("store.onlyLeft", { n: item.stockCount ?? 0 }) : k("store.outOfStock");
  return (
    <span className="inline-flex items-center gap-1.5 text-caption text-ink-2">
      <span aria-hidden className={cn("size-2 rounded-full", STATUS_CLASSES[family].solid)} />
      {word}
    </span>
  );
}

function Picture({ item, className }: { item: StorefrontItem; className?: string }) {
  return (
    <div className={cn("relative aspect-square overflow-hidden rounded-xl bg-subtle", className)}>
      {item.imageUrl ? (
        <AppImage src={item.imageUrl} alt="" fill sizes="200px" className="object-cover" />
      ) : (
        <span aria-hidden className="flex size-full items-center justify-center text-ink-3">
          <Package className="size-1/3" />
        </span>
      )}
    </div>
  );
}

/** The add control: a stepper and "Add" (a round plus on a phone until the first add). */
function AddControl({ item, onAdd, inCart = 0, canOrder = true }: CardProps) {
  const k = useKitText();
  const [quantity, setQuantity] = React.useState(1);
  const [busy, setBusy] = React.useState(false);
  if (!canOrder) return null;
  const add = async () => {
    setBusy(true);
    try {
      await onAdd?.(item, quantity);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2">
      <QuantityStepper value={quantity} min={1} onChange={setQuantity} label={item.name} disabled={item.stock === "out"} className={cn(inCart === 0 && "max-sm:hidden")} />
      {inCart === 0 ? (
        <IconButton label={k("store.add")} variant="secondary" className="sm:hidden" disabled={item.stock === "out" || busy} onClick={add}>
          <Plus aria-hidden />
        </IconButton>
      ) : null}
      <Button variant="secondary" size="sm" disabled={busy || item.stock === "out"} className={cn(inCart === 0 && "max-sm:hidden")} onClick={add}>
        {inCart > 0 ? k("store.added", { n: inCart }) : k("store.add")}
      </Button>
    </div>
  );
}

function Price({ item, pricesHidden, priceLabel, k }: { item: StorefrontItem; pricesHidden?: boolean; priceLabel?: boolean; k: KitT }) {
  if (pricesHidden) return <p className="text-small text-ink-2">{k("store.signInPrices")}</p>;
  return (
    <div>
      {priceLabel ? <p className="text-caption text-ink-3">{k("store.yourPrice")}</p> : null}
      <p className="flex items-baseline gap-2">
        <span className="text-title-3 tabular-nums">{item.price}</span>
        {item.listPrice ? <span className="text-caption tabular-nums text-ink-3 line-through">{item.listPrice}</span> : null}
      </p>
      {item.tierHint ? <p className="text-caption text-status-info-ink">{item.tierHint}</p> : null}
    </div>
  );
}

/** One product card (K8): picture, name, price, stock, then the add control. No blue button (P1). */
export function StorefrontCard(props: CardProps) {
  const k = useKitText();
  const { item, pricesHidden } = props;
  return (
    <article data-slot="storefront-card" data-stock={item.stock} className="flex flex-col gap-3 rounded-card border border-border bg-card p-3 shadow-card transition-shadow hover:border-border-strong hover:shadow-e2 sm:p-4">
      <div className="relative">
        <Picture item={item} />
        {item.badge ? <span className={cn("absolute start-2 top-2 rounded-full border px-2 py-0.5 text-caption font-medium", BADGE[item.badge.tone])}>{item.badge.label}</span> : null}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <a href={item.href} className="line-clamp-2 text-body font-medium outline-none after:absolute focus-visible:underline">
          {item.name}
        </a>
        {item.meta ? <p className="text-caption text-ink-3">{item.meta}</p> : null}
        <Price item={item} pricesHidden={pricesHidden} priceLabel={props.priceLabel} k={k} />
        <StockChip item={item} k={k} />
      </div>
      {!pricesHidden ? <AddControl {...props} /> : null}
    </article>
  );
}

/** One product row (K8 list view, 72px): thumb, name and SKU, price, stock, stepper and Add. */
export function StorefrontRow(props: CardProps) {
  const k = useKitText();
  const { item, pricesHidden } = props;
  return (
    <div data-slot="storefront-row" data-stock={item.stock} role="listitem" className="flex min-h-[72px] flex-wrap items-center gap-4 border-b border-border px-4 py-2 last:border-b-0">
      <Picture item={item} className="size-12 shrink-0" />
      <div className="min-w-0 flex-1">
        <a href={item.href} className="block truncate text-body font-medium outline-none focus-visible:underline">
          {item.name}
        </a>
        {item.meta ? <p className="text-caption text-ink-3">{item.meta}</p> : null}
      </div>
      <div className="w-36">
        <Price item={item} pricesHidden={pricesHidden} priceLabel={props.priceLabel} k={k} />
      </div>
      <div className="w-28">
        <StockChip item={item} k={k} />
      </div>
      {!pricesHidden ? <AddControl {...props} /> : null}
    </div>
  );
}

/** K8 StorefrontGrid: browse and add to cart (the B2B catalogue, the portal's browse, memberships, digital goods). */
export function StorefrontGrid({
  items,
  view,
  onViewChange,
  onAdd,
  inCart = {},
  canOrder = true,
  pricesHidden = false,
  askAdmin,
  priceLabel = false,
  toolbar,
  empty,
  state = "ready",
  onRetry,
}: {
  items: StorefrontItem[];
  view: "grid" | "list";
  onViewChange: (view: "grid" | "list") => void;
  onAdd?: AddHandler;
  /** Quantity in the cart by item id. */
  inCart?: Record<string, number>;
  canOrder?: boolean;
  pricesHidden?: boolean;
  /** Name of the person who can grant ordering access, for the banner when `canOrder` is false. */
  askAdmin?: string;
  priceLabel?: boolean;
  /** The page's search, category chips and sort, in the toolbar before the view switch. */
  toolbar?: React.ReactNode;
  /** The page's EmptyState: "nothing yet" or "nothing found". */
  empty?: React.ReactNode;
  state?: PatternState;
  onRetry?: () => void;
}) {
  const k = useKitText();
  if (state === "forbidden") return <div data-slot="storefront-grid" data-state="forbidden">{empty}</div>;

  return (
    <div data-slot="storefront-grid" data-state={state} data-view={view} className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">{toolbar}</div>
        <Tabs value={view} onValueChange={(next) => onViewChange(next as "grid" | "list")}>
          <TabsList aria-label={k("store.view")}>
            <TabsTrigger value="grid" aria-label={k("store.grid")}>
              <LayoutGrid aria-hidden />              <span className="max-sm:sr-only">{k("store.grid")}</span>
            </TabsTrigger>
            <TabsTrigger value="list" aria-label={k("store.list")}>
              <List aria-hidden />              <span className="max-sm:sr-only">{k("store.list")}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {!canOrder && askAdmin ? <WarningBanner>{k("store.askAccess", { admin: askAdmin })}</WarningBanner> : null}

      {state === "loading" ? (
        <div className="grid grid-cols-2 gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(200px,45%),1fr))] xl:gap-6" aria-busy>
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="space-y-3 rounded-card border border-border bg-card p-3">
              <Skeleton className="aspect-square w-full rounded-xl" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/3" />
            </div>
          ))}
        </div>
      ) : state === "error" ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft p-4 text-small text-status-danger-ink">
          <span>{k("store.error")}</span>
          {onRetry ? (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              {k("common.retry")}
            </Button>
          ) : null}
        </div>
      ) : items.length === 0 ? (
        (empty ?? <p className="py-8 text-center text-small text-ink-3">{k("store.nothingYet")}</p>)
      ) : view === "grid" ? (
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(200px,45%),1fr))] xl:gap-6">
          {items.map((item) => (
            <StorefrontCard key={item.id} item={item} onAdd={onAdd} inCart={inCart[item.id]} canOrder={canOrder} pricesHidden={pricesHidden} priceLabel={priceLabel} />
          ))}
        </div>
      ) : (
        <div role="list" className="overflow-hidden rounded-card border border-border bg-card shadow-card">
          {items.map((item) => (
            <StorefrontRow key={item.id} item={item} onAdd={onAdd} inCart={inCart[item.id]} canOrder={canOrder} pricesHidden={pricesHidden} priceLabel={priceLabel} />
          ))}
        </div>
      )}
    </div>
  );
}
