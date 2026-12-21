"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Star } from "@/components/icons/filled/star";
import { Button } from "@/components/ui/button";
import { POSStockElsewhereLine } from "@/components/pos/pos-stock-elsewhere";
import type { POSProductTileState } from "@/components/pos/pos-counter-catalog";
import { CartStepper } from "@/components/pos/till/cart-stepper";
import { ProductPicture } from "@/components/pos/till/product-picture";
import { useProductGestures } from "@/components/pos/till/use-product-gestures";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { productSize } from "@/lib/pos/product-size";
import type { POSProduct } from "@/lib/pos/pos-types";
import type { CategoryColorKey } from "@/lib/catalog/category-colors";
import { cn } from "@/lib/utils";

/**
 * The Counter's list: the picture, the code, the item, the price (and the end control, which is the row's own width). The code goes
 * first when the list is narrow (a 1024 screen with the cart open leaves it about 460 px): the name keeps the room, the code
 * comes back from 38rem of list. The head and the rows share both.
 */
const CODE_COLUMNS = "grid-cols-[3rem_minmax(0,1fr)_auto] @min-[38rem]:grid-cols-[3rem_minmax(4rem,6rem)_minmax(0,1fr)_auto] @max-[28rem]:grid-cols-[3rem_minmax(0,1fr)]";
const CODE_CELL = "hidden @min-[38rem]:block";
const PLAIN_COLUMNS = "grid-cols-[3rem_minmax(0,1fr)_auto] @max-[28rem]:grid-cols-[3rem_minmax(0,1fr)]";
/**
 * W6-P0 (E-T-1): under 28rem of list (the rail open beside the cart at 1024 leaves about 330 px) the picture, the name, the
 * price and the end slot no longer fit in one line: the name was left 64 px and then 4 px ("A"). The price and the end slot
 * go on a second line under the name, which keeps the whole width.
 */
const NARROW_END = "@max-[28rem]:col-start-2 @max-[28rem]:justify-between";

/** The plain piece ("pc"): a whole-number unit named as one; the default every product has, so the row need not say it. */
function isPlainPiece(unit: { symbol: string; decimals: number }): boolean {
  return unit.decimals === 0 && /^(pc|pcs|unit|units)$/i.test(unit.symbol.trim());
}

/** The end slot of a row: the stepper's width, which the + and the stepper stand in. The head holds the same room, so PRICE sits over the prices. */
const END_SLOT = "w-30";

/** The Counter list's header row (the code column): sticky where the list scrolls alone (D-28). Same columns and same end room as the rows. */
export function ProductRowHead({ sticky = true, showCode = true }: { sticky?: boolean; /** The code column is left out where codes only repeat the names (till/product-code.ts). */ showCode?: boolean }) {
  const tp = useTranslations("pos");
  return (
    <div className={cn("grid items-center gap-3 border-b border-border bg-muted px-4 py-2 text-caption font-semibold text-ink-2 @max-[28rem]:hidden", sticky && "sticky top-0 z-10", showCode ? CODE_COLUMNS : PLAIN_COLUMNS)}>
      <span />
      {showCode ? <span className={CODE_CELL}>{tp("counter.sku")}</span> : null}
      <span>{tp("counter.item")}</span>
      <span className="flex items-center gap-3">
        <span className="text-end tabular-nums">{tp("counter.price")}</span>
        <span aria-hidden className={cn("shrink-0", END_SLOT)} />
      </span>
    </div>
  );
}

export interface ProductRowProps extends POSProductTileState {
  product: POSProduct;
  favourite?: boolean;
  canEditFavourites?: boolean;
  favouritesOffline?: boolean;
  favouriteSaving?: boolean;
  onPick: (product: POSProduct) => void;
  onStepDown?: (product: POSProduct) => void;
  onRemoveFromSale?: (product: POSProduct) => void;
  /** A tap on it is not answered yet (a restaurant tab's): the minus and Remove wait, as there is no line to change. */
  pending?: boolean;
  /** What Remove reads at a table ("Remove from this round (×2)"); absent: "Remove from sale (×N)". */
  removeLabel?: string;
  /** G3: ask another branch for an item out here; absent (offline) hides the action. */
  onRequest?: (product: POSProduct) => void;
  /** Posmic BT T2 Pharmacy (D-758): a medicine's alternative brands; absent (offline, not a pharmacy) hides the action. */
  onAlternatives?: (product: POSProduct) => void;
  /** Posmic D-836: a product's details in an electronics or auto parts shop; absent (offline, another type) hides the action. */
  onDetails?: (product: POSProduct) => void;
  onToggleFavourite?: (product: POSProduct) => void;
  formatQty: (qty: number, decimals: number) => string;
  fp: (value: number) => string;
  /** The price as the row says it (a restaurant tab's channel price, "from …", "· options"); absent: the product's price. */
  priceText?: string;
  /** What follows the price ("options"). */
  priceNote?: string;
  tone?: CategoryColorKey | null;
  /** The category's icon, drawn on the tile a product with no picture shows. */
  icon?: string | null;
  /** The Counter's list has a code column before the name; the grid's list view does not. */
  showCode?: boolean;
  /** Lines a long name keeps before the ellipsis: 2 in the Counter, which is only a list (near-identical names stay apart). */
  nameLines?: 1 | 2;
  /** The item's dietary and allergen marks (a restaurant's), under the name; absent, none. */
  marks?: React.ReactNode;
  hideStock?: boolean;
  /** A write is running (a restaurant tab's), or the row is otherwise closed. */
  disabled?: boolean;
  tabIndex?: number;
  onFocusProduct?: (product: POSProduct) => void;
  ariaLabel?: string;
  /** A restaurant tab's hooks on the row (`data-tab-product`, `data-sold-out`) and its count (`data-rt-qty-badge`). */
  tabHooks?: boolean;
}

/**
 * One row of a product list (COUNTER-2 §4.5), like the phone's ProductRow: the picture, the name on one line with its star,
 * "pc · 34 in stock" and the marks under it, the price, and at the end a + , or, once the product is in the sale, the
 * quantity pill and a row in the action tint. Drawn again only when its own figures change (TILL, owner 26 Nov). The whole row
 * adds one; the hold, the menu and the Context Menu key are the card's (`useProductGestures`).
 */
export const ProductRow = React.memo(function ProductRow({
  product,
  totalInCart,
  stockIsALimit,
  isOutOfStock,
  onSale,
  stock,
  combo,
  unavailable,
  favourite = false,
  canEditFavourites = false,
  favouritesOffline = false,
  favouriteSaving = false,
  onPick,
  onStepDown,
  onRemoveFromSale,
  pending = false,
  onRequest,
  onAlternatives,
  onDetails,
  removeLabel,
  onToggleFavourite,
  formatQty,
  fp,
  priceText,
  priceNote,
  tone,
  icon,
  showCode = false,
  nameLines = 1,
  marks,
  hideStock = false,
  disabled = false,
  tabIndex,
  onFocusProduct,
  ariaLabel,
  tabHooks = false,
}: ProductRowProps) {
  const tp = useTranslations("pos");
  const tf = useFallbackTranslator(useTranslations());
  const code = product.sku || product.barcode;
  const closed = isOutOfStock || disabled;
  const inSale = totalInCart > 0 && !isOutOfStock;
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  // A product with variants: the menu offers its picker (a tap opens it too).
  const hasOptions = product.variants.length > 0;
  const requestable = isOutOfStock && !!product.elsewhere?.length && onRequest !== undefined;

  const gestures = useProductGestures({
    name: product.name,
    favourite,
    canEditFavourites,
    favouritesOffline,
    favouriteSaving,
    onToggleFavourite: onToggleFavourite ? () => onToggleFavourite(product) : undefined,
    unitsInSale: totalInCart,
    onRemoveFromSale: onRemoveFromSale && !pending ? () => onRemoveFromSale(product) : undefined,
    onOptions: hasOptions ? () => onPick(product) : undefined,
    removeLabel,
    onRequest: requestable ? () => onRequest?.(product) : undefined,
    onAlternatives: onAlternatives && (product.medicine?.generics.length ?? 0) > 0 ? () => onAlternatives(product) : undefined,
    onDetails: onDetails ? () => onDetails(product) : undefined,
    holdEnabled: !disabled,
    onMenuClosed: () => buttonRef.current?.focus(),
  });

  const statusWord = unavailable ? tf("pos.till2.soldOut", "Sold out") : tp("outOfStock");
  const price = priceText ?? fp(product.price);
  const elsewhere = isOutOfStock && product.elsewhere?.length ? product.elsewhere : null;
  const showStock = !hideStock && stockIsALimit && !isOutOfStock;
  // E-T-17: "pc" under every name says nothing: the unit shows only where it is not the plain piece.
  const sizeWord = productSize(product) ?? (isPlainPiece(product.unit) ? null : product.unit.symbol);

  return (
    <div
      role="listitem"
      className={cn("group/row relative flex min-h-16 touch-pan-y select-none items-center gap-3 border-b border-border bg-card pe-4 [-webkit-touch-callout:none] last:border-b-0", inSale && "bg-action-soft", gestures.lifted && "z-20 shadow-e3 motion-reduce:opacity-90")}
      data-product-row=""
      data-product-id={product._id}
      {...gestures.handlers}
    >
      <Button
        ref={buttonRef}
        type="button"
        variant={null}
        size={null}
        // A write running closes the card for the moment (`disabled`); a product that cannot be taken stays reachable (`aria-disabled`) so
        // the menu's Request is too.
        disabled={disabled || undefined}
        aria-disabled={isOutOfStock || undefined}
        aria-label={ariaLabel}
        aria-haspopup={gestures.hasMenu ? "menu" : undefined}
        tabIndex={tabIndex}
        onFocus={onFocusProduct ? () => onFocusProduct(product) : undefined}
        onClick={() => {
          if (!closed) onPick(product);
        }}
        // The whole row but the stepper is the button: picture, code, name, price and the +.
        className={cn(
          "grid min-h-16 min-w-0 flex-1 items-center gap-3 whitespace-normal rounded-none py-2 ps-4 text-start font-normal outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring-soft",
          showCode ? CODE_COLUMNS : PLAIN_COLUMNS,
          isOutOfStock ? "cursor-not-allowed" : disabled ? "cursor-wait" : "cursor-pointer hover:bg-muted/50 active:bg-action-soft",
        )}
        data-tab-product={tabHooks ? product.name : undefined}
        data-sold-out={tabHooks && isOutOfStock ? "" : undefined}
        title={product.name}
      >
        <span className="relative block size-12 overflow-hidden rounded-tile bg-muted">
          <ProductPicture src={product.images?.[0]} name={product.name} tone={tone} icon={icon} pixels={96} fadeOut={isOutOfStock} />
        </span>
        {showCode ? <span className={cn("truncate font-mono text-small text-ink-2", CODE_CELL)}>{code || "—"}</span> : null}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            {/* A long name keeps the lines it is given: two in the Counter's list (near-identical names stay apart), else one. */}
            <span className={cn("text-body font-semibold", nameLines === 2 ? "line-clamp-2" : "truncate", isOutOfStock ? "text-ink-2" : "text-foreground")}>{product.name}</span>
            {favourite ? <Star filled aria-hidden className="size-3.5 shrink-0 text-status-warning" data-favourite-mark="" /> : null}
            {combo ? <span className="shrink-0 rounded-full bg-action-soft px-2 py-0.5 text-caption font-semibold text-action-ink">{tp("combo.badge")}</span> : null}
            {isOutOfStock ? <span className="shrink-0 rounded-full bg-status-danger-soft px-2 py-0.5 text-caption font-semibold text-status-danger-ink">{statusWord}</span> : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink-2">
            {elsewhere ? (
              <span data-testid="pos-stock-elsewhere" className="min-w-0">
                <POSStockElsewhereLine elsewhere={elsewhere} decimals={product.unit.decimals} max={2} />
              </span>
            ) : (
              <span className="min-w-0 truncate">
                {combo ? (
                  stockIsALimit ? tp("combo.canMake", { count: stock }) : tp("combo.noLimit")
                ) : (
                  <>
                    {/* The pack size ("12 fl oz"), stored or read off the name; the unit when there is none. */}
                    {sizeWord}
                    {showStock ? `${sizeWord ? " · " : ""}${tp("counter.inStock", { qty: formatQty(stock, product.unit.decimals), unit: product.unit.symbol })}` : null}
                  </>
                )}
                {product.variants.length > 0 ? `${sizeWord || showStock ? " · " : ""}${tp("counter.variants", { count: product.variants.length })}` : null}
              </span>
            )}
            {marks ? <span className="shrink-0">{marks}</span> : null}
          </span>
        </span>
        <span className={cn("flex items-center gap-3", NARROW_END)}>
          <span className="flex flex-col items-end @max-[28rem]:items-start">
            <span className={cn("text-body font-bold tabular-nums", onSale ? "text-status-success-ink" : isOutOfStock ? "text-ink-2" : "text-foreground")}>
              {price}
              {priceText === undefined && product.unit.decimals > 0 ? <span className="text-caption font-normal text-ink-2">/{product.unit.symbol}</span> : null}
              {priceNote ? <span className="text-caption font-normal text-ink-2"> · {priceNote}</span> : null}
            </span>
            {onSale ? <span className="text-caption tabular-nums text-ink-3 line-through">{fp(product.comparePrice!)}</span> : null}
          </span>
          {/* The end slot is the stepper's width in every state, so a row going into the sale never moves its name or its price: the
              + is the row's own picture of "adds one" (the row is the button); in the sale the stepper stands over the slot. */}
          <span className={cn("flex h-10 shrink-0 items-center justify-end", END_SLOT)}>
            {inSale ? null : (
              <span aria-hidden className={cn("flex size-10 items-center justify-center rounded-full", isOutOfStock ? "text-disabled" : "text-action-ink group-hover/row:bg-action-soft")}>
                <Plus className="size-5" />
              </span>
            )}
          </span>
        </span>
      </Button>
      {inSale ? (
        <CartStepper
          qtyText={formatQty(totalInCart, product.unit.decimals)}
          atOne={totalInCart <= 1}
          onMinus={() => onStepDown?.(product)}
          onPlus={() => onPick(product)}
          labels={{ less: tp("qty.less"), more: tp("qty.more"), remove: tf("pos.till2.removeNamed", "Remove {name}", { name: product.name }) }}
          disabled={disabled}
          minusDisabled={pending}
          className="absolute end-4 top-1/2 -translate-y-1/2 @max-[28rem]:top-auto @max-[28rem]:bottom-2 @max-[28rem]:translate-y-0"
        />
      ) : null}
      {tabHooks && inSale ? <span data-rt-qty-badge="" className="sr-only">{totalInCart}</span> : null}
      {gestures.menu}
    </div>
  );
});

/**
 * The list view's frame: a rounded list card (D-6: space and shade before borders), the rows inside. Two lists side by side
 * once the pane is 720 wide, as the phone does from its LIST_PAIRS_FROM; the Counter's list (the code column) stays one.
 */
export function ProductList({ children, showCode = false, className, listProps }: { children: React.ReactNode; showCode?: boolean; className?: string; /** The list's own element (the grid's arrow keys, a hook). */ listProps?: React.HTMLAttributes<HTMLDivElement> & { [hook: `data-${string}`]: string } }) {
  return (
    <div className={cn("@container", className)}>
      <div role="list" {...listProps} className={cn("overflow-hidden rounded-panel border border-border bg-card", !showCode && "@min-[720px]:grid @min-[720px]:grid-cols-2 @min-[720px]:[&>*:nth-child(odd)]:border-e")} data-product-list="">
        {children}
      </div>
    </div>
  );
}
