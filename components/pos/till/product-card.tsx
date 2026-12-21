"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Star } from "@/components/icons/filled/star";
import { Button } from "@/components/ui/button";
import { POSStockElsewhereLine } from "@/components/pos/pos-stock-elsewhere";
import type { POSProductTileState } from "@/components/pos/pos-counter-catalog";
import { CartStepper } from "@/components/pos/till/cart-stepper";
import { ProductPicture } from "@/components/pos/till/product-picture";
import { useProductGestures } from "@/components/pos/till/use-product-gestures";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { POS_TILE_IMAGE_SIZE } from "@/lib/pos/offline-images";
import { productSize } from "@/lib/pos/product-size";
import type { POSProduct } from "@/lib/pos/pos-types";
import type { CategoryColorKey } from "@/lib/catalog/category-colors";
import { cn } from "@/lib/utils";

/** W6-T1 (E-T-4): the stock badge is for what is running out, with a word ("4 left"); a plain number on every card said nothing. */
const LOW_STOCK = 5;

/** A number and its short unit ("500 g") stay on one line in the name; the stored name is not changed. */
const NO_BREAK_SPACE = String.fromCharCode(160);
const MICRO_SIGN = String.fromCharCode(181);
const NUMBER_UNIT_GAP = new RegExp(`(\\d)\\s+(?=[A-Za-z${MICRO_SIGN}]{1,3}\\b)`, "g");
function nameForCard(name: string): string {
  return name.replace(NUMBER_UNIT_GAP, `$1${NO_BREAK_SPACE}`);
}

export interface ProductCardProps extends POSProductTileState {
  product: POSProduct;
  /** On the cashier's quick keys (the star lit). */
  favourite: boolean;
  /** The seat may edit the quick keys, online. */
  canEditFavourites: boolean;
  /** Offline: Favourite is offered, disabled, with its reason. */
  favouritesOffline?: boolean;
  favouriteSaving: boolean;
  onPick: (product: POSProduct) => void;
  /** The stepper's minus: one fewer, and at one the line comes off. */
  onStepDown?: (product: POSProduct) => void;
  /** Hold or menu: every line of the product off the sale, with an Undo. */
  onRemoveFromSale?: (product: POSProduct) => void;
  /** A tap on it is not answered yet (a restaurant tab's): the minus and Remove wait, as there is no line to change. */
  pending?: boolean;
  /** What Remove reads at a table ("Remove from this round (×2)"); absent: "Remove from sale (×N)". */
  removeLabel?: string;
  /** G3: ask another branch for it; absent (offline) hides the action. */
  onRequest?: (product: POSProduct) => void;
  /** Posmic BT T2 Pharmacy (D-758): a medicine's alternative brands; absent (offline, not a pharmacy) hides the action. */
  onAlternatives?: (product: POSProduct) => void;
  /** Posmic D-836: a product's details in an electronics or auto parts shop; absent (offline, another type) hides the action. */
  onDetails?: (product: POSProduct) => void;
  onToggleFavourite?: (product: POSProduct) => void;
  formatQty: (qty: number, decimals: number) => string;
  fp: (value: number) => string;
  /** The price as the card says it (a restaurant tab's channel price, "from …", "· options"); absent: the product's price. */
  priceText?: string;
  /** What follows the price at L, where there is room ("options"); the smaller tiers drop it (the card still opens the options). */
  priceNote?: string;
  /** The category's colour, for the tile a product with no picture shows. */
  tone?: CategoryColorKey | null;
  /** The category's icon, drawn on that tile. */
  icon?: string | null;
  /** The item's dietary and allergen marks (a restaurant's): drawn on every card, in or out of the sale; absent, none. */
  marks?: React.ReactNode;
  /** A restaurant's Add items: no stock figure (it shows sold out instead). */
  hideStock?: boolean;
  /** A write is running: nothing more is added until it answers. */
  disabled?: boolean;
  tabIndex?: number;
  onFocusProduct?: (product: POSProduct) => void;
  ariaLabel?: string;
  /** A restaurant tab's hooks on the card (`data-tab-product`, `data-sold-out`, `data-rt-qty-badge`). */
  tabHooks?: boolean;
}

/**
 * One card of the till's product grid (Beam, Lane; Aisle's picker; Add items), COUNTER-2 §4.4. TILL speed (owner, 26 Nov): a
 * card of its own, drawn again only when its own figures change, so adding a product redraws one card, not the whole grid.
 * Every prop is a value or a callback the terminal keeps stable.
 *
 * Compact (owner, IN-0084): the picture, then the name (two lines at most) and the price right under it, then the dietary and
 * allergen marks and the combo word on every card, in or out of the sale; the grid's rows keep the cards one height, any room
 * left falls below the marks, never between the name and the price. A product in the sale gets a 2 px border in the accent's
 * ink (at least 4.5:1 on the page, light and dark) and a stepper in the picture's bottom-end corner, clear of the marks and off the middle of the dish; tapping
 * the card outside it still adds one. The corners are concentric: the card's 24 px is the favourite circle's 12 plus its
 * 12 px inset, the picture's 16 the card's less its 8 px of padding and border. The stock word sits top-end on the picture.
 * The card sets its tier by its own width (a container query), not by the per-row number: L from 168, M from 120, S under it.
 *
 * A touch hold lifts it onto the drop bar (Favourite, Remove from sale); the same actions are in the card menu for the mouse
 * (right-click) and the keyboard (Context Menu key, Shift+F10), and the favourite star toggles on hover or focus (D-37).
 */
export const ProductCard = React.memo(function ProductCard({
  product,
  totalInCart,
  stockIsALimit,
  isOutOfStock,
  onSale,
  stock,
  combo,
  unavailable,
  favourite,
  canEditFavourites,
  favouritesOffline = false,
  favouriteSaving,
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
  marks,
  hideStock = false,
  disabled = false,
  tabIndex,
  onFocusProduct,
  ariaLabel,
  tabHooks = false,
}: ProductCardProps) {
  const tp = useTranslations("pos");
  const tf = useFallbackTranslator(useTranslations());
  const size = productSize(product);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const closed = isOutOfStock || disabled;
  const inSale = totalInCart > 0 && !isOutOfStock;
  // A product with variants: the menu offers its picker (a tap opens it too).
  const hasOptions = product.variants.length > 0;
  const requestable = isOutOfStock && !!product.elsewhere?.length && onRequest !== undefined;
  const comboWord = combo && !isOutOfStock;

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
  const showStock = !hideStock && stockIsALimit && !isOutOfStock && stock > 0 && stock <= LOW_STOCK;
  const price = priceText ?? fp(product.price);
  const elsewhere = isOutOfStock && product.elsewhere?.length ? product.elsewhere : null;
  const stepperLabels = {
    less: tp("qty.less"),
    more: tp("qty.more"),
    remove: tf("pos.till2.removeNamed", "Remove {name}", { name: product.name }),
  };
  const star = onToggleFavourite && (canEditFavourites || favouritesOffline) ? (
    <Button
      type="button"
      variant="quiet"
      size="icon"
      aria-pressed={favourite}
      aria-label={gestures.favouriteLabel}
      title={favouritesOffline && !canEditFavourites ? tf("pos.till2.favouritesOnline", "Favourites change when you are online") : gestures.favouriteLabel}
      disabled={favouriteSaving || !canEditFavourites}
      onClick={() => onToggleFavourite(product)}
      onPointerDown={(event) => event.stopPropagation()}
      // On a mouse: shown on hover and on keyboard focus. A touch screen has the hold instead and no button here (D-37).
      className="absolute start-2 top-2 z-10 size-8 rounded-full bg-popover/90 text-status-warning opacity-0 shadow-e1 transition-opacity hover:bg-popover hover:text-status-warning pointer-coarse:hidden group-hover/card:opacity-100 group-focus-within/card:opacity-100"
      data-favourite-toggle=""
    >
      <Star filled={favourite} aria-hidden className="size-4" />
    </Button>
  ) : null;

  return (
    <div
      className={cn("group/card @container relative h-full touch-pan-y select-none [-webkit-touch-callout:none]", gestures.lifted && "z-20 motion-safe:scale-[1.03] motion-reduce:opacity-90")}
      data-product-card=""
      data-product-id={product._id}
      {...gestures.handlers}
    >
      {/* TOUCH (owner, 26 Nov): the whole card is the tap target: a bordered card, the picture on top, a name and a price under it. */}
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
        className={cn(
          "group flex h-full w-full flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-3xl border bg-card p-1.5 text-start font-normal shadow-card transition-[box-shadow,border-color,background-color] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring-soft",
          isOutOfStock ? "cursor-not-allowed border-border" : disabled ? "cursor-wait border-border" : "cursor-pointer hover:border-action/50 active:bg-action-soft",
          // The accent's ink, not the accent: a pale accent (a lime) on a light page was hard to see.
          inSale ? "border-2 border-action-ink" : "border-border",
          gestures.lifted && "shadow-e3",
        )}
        data-tab-product={tabHooks ? product.name : undefined}
        data-sold-out={tabHooks && isOutOfStock ? "" : undefined}
        title={product.name}
      >
        <span className="relative block aspect-square w-full overflow-hidden rounded-xl bg-muted" data-card-picture="">
          <ProductPicture src={product.images?.[0]} name={product.name} tone={tone} icon={icon} pixels={POS_TILE_IMAGE_SIZE} fadeOut={isOutOfStock} />
          {/* The sold-out word, bottom-start on the picture (a product that cannot be taken has no stepper there). */}
          {isOutOfStock ? (
            <span className="absolute bottom-1.5 start-1.5 whitespace-nowrap rounded-full bg-status-danger px-1.5 py-0.5 text-caption font-semibold text-white @min-[120px]:px-2">{statusWord}</span>
          ) : null}
          {showStock ? (
            <span className="absolute end-1.5 top-1.5 flex min-w-6 items-center justify-center rounded-full bg-status-warning-soft px-2 text-caption font-semibold tabular-nums text-status-warning-ink shadow-e1" title={combo ? tp("combo.canMake", { count: stock }) : undefined}>
              {tf("pos.till2.stockLeft", "{qty} left", { qty: formatQty(stock, product.unit.decimals) })}
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col gap-1 px-1 pb-1 pt-2">
          <span className={cn("line-clamp-2 text-small font-semibold @min-[120px]:text-body @min-[168px]:text-title-3", isOutOfStock ? "text-ink-2" : "text-foreground")}>{nameForCard(product.name)}</span>
          <span className="flex items-baseline justify-between gap-2">
            {elsewhere ? (
              <span data-testid="pos-stock-elsewhere" className="min-w-0">
                <POSStockElsewhereLine elsewhere={elsewhere} decimals={product.unit.decimals} max={1} />
              </span>
            ) : (
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className={cn("text-small font-bold tabular-nums @min-[120px]:text-body @min-[168px]:text-title-2", onSale ? "text-status-success-ink" : isOutOfStock ? "text-ink-2" : "text-foreground")}>
                  {price}
                  {priceText === undefined && product.unit.decimals > 0 ? <span className="text-caption font-normal text-ink-2">/{product.unit.symbol}</span> : null}
                </span>
                {onSale ? <span className="hidden text-caption tabular-nums text-ink-3 line-through @min-[120px]:inline">{fp(product.comparePrice!)}</span> : null}
                {priceNote ? <span className="hidden text-caption text-ink-2 @min-[168px]:inline">{priceNote}</span> : null}
              </span>
            )}
            {/* The pack size ("12 fl oz"): at L only, at the row's end. */}
            {size && !elsewhere ? (
              <span className="hidden min-w-0 truncate text-end text-small text-ink-2 @min-[168px]:block" title={size}>
                {size}
              </span>
            ) : null}
          </span>
          {/* The item's marks (dietary flags, allergens) and the combo word, on every card whether or not it is in the sale (owner,
              IN-0084), below the price where the stepper never reaches. */}
          {marks || comboWord ? (
            <span className="flex min-w-0 flex-wrap items-center gap-1" data-card-marks="">
              {comboWord ? <span className="rounded-full bg-action px-2 py-0.5 text-caption font-semibold text-action-foreground">{tp("combo.badge")}</span> : null}
              {marks}
            </span>
          ) : null}
        </span>
      </Button>
      {star}
      {favourite ? (
        // The favourite mark: a 24 px circle with a filled star, only when the product is a favourite (decorative: the state
        // is in the card menu and the toggle).
        <span aria-hidden className="pointer-events-none absolute start-3 top-3 z-[5] flex size-6 items-center justify-center rounded-full bg-popover/90 text-status-warning" data-favourite-mark="">
          <Star filled className="size-3.5" />
        </span>
      ) : null}
      {inSale ? (
        // In the picture's bottom-end corner, so nothing under the picture is covered, no room is kept below it, and the dish in
        // the middle of the photo stays in sight (IN-0321: centred, on a 96 px picture, it sat on the dish). The box is the
        // picture's own, a square: 8 px in (2 px border and 6 px padding), the card's width by container units less 16 px both ways.
        // On a narrow card the stepper is as wide as the picture, so it is centred there all the same.
        <span className="pointer-events-none absolute inset-x-2 top-2 flex h-[calc(100cqw-1rem)] items-end justify-end p-1.5" data-card-stepper="">
          <span className="pointer-events-auto">
            <CartStepper
              variant="card"
              qtyText={formatQty(totalInCart, product.unit.decimals)}
              atOne={totalInCart <= 1}
              onMinus={() => onStepDown?.(product)}
              onPlus={() => onPick(product)}
              labels={stepperLabels}
              disabled={disabled}
              minusDisabled={pending}
            />
          </span>
          {tabHooks ? <span data-rt-qty-badge="" className="sr-only">{totalInCart}</span> : null}
        </span>
      ) : null}
      {gestures.menu}
    </div>
  );
});
