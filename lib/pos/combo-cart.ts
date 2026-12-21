import type { POSCartItem, POSCombo, POSComboPart, POSProduct } from "@/lib/pos/pos-types";
import { comboPartLimits, combosMakeable } from "@/lib/products/combo-availability";
import { productTracksStock, UNTRACKED_PURCHASE_CAP } from "@/lib/products/stock-policy";
import { priceCombo, type ComboPricing } from "@/lib/sales/combo-pricing";
import { withTillOversellPolicy, type PosSettings } from "@/lib/settings/sections/pos";

/**
 * A combo at the till (docs/COMBO_PLAN.md §4.5). The cart holds a combo as
 * one line, with its parts as the catalogue gave them; the server sells it as
 * one ordinary line per part (lib/sales/combo-lines.ts) and prices it from
 * its own records. The till works the same price out with the same helper
 * (lib/sales/combo-pricing.ts), so what the cashier sees is what the sale
 * charges.
 *
 * - How many can be made follows the till's stock rule too (Settings → POS
 *   "sell below zero"): a part the till may sell past zero does not hold the
 *   combo back.
 * - `cartDemand` adds up what the whole cart takes of each item: two Family
 *   Packs and 92 kg of loose rice take 102 kg of rice. A line's own limit
 *   (`maxStock`) cannot see that.
 *
 * Client-safe.
 */

type OversellSettings = Pick<PosSettings, "oversellPolicy">;

/** "productId:variantId", as the cart and the shelves key an item. */
export function itemKey(productId: string, variantId?: string | null): string {
  return `${productId}:${variantId ?? ""}`;
}

/** Whether a part's stock holds the combo back at this till. */
function partLimits(part: POSComboPart, pos?: OversellSettings | null): boolean {
  return comboPartLimits(pos ? withTillOversellPolicy(pos, part) : part);
}

/** Combos the till may sell from its parts' shelves; null when no part's stock limits it, 0 when a part is not sold. */
export function comboCanMake(combo: Pick<POSCombo, "items">, pos?: OversellSettings | null): number | null {
  return combosMakeable(combo.items.map((part) => ({ qtyEach: part.qty, available: part.stock, limits: partLimits(part, pos), sellable: part.sellable })));
}

/** The cart line's combo: what one holds, as the catalogue priced it (docs/COMBO_PLAN.md §4.5). */
export function comboCartFields(product: POSProduct): Pick<POSCartItem, "combo"> {
  if (!product.combo) return {};
  return {
    combo: {
      comboId: product._id,
      priceMode: product.combo.priceMode,
      ...(product.combo.percentOff !== undefined ? { percentOff: product.combo.percentOff } : {}),
      listTotal: product.combo.listTotal,
      items: product.combo.items.map((item) => ({ ...item })),
    },
  };
}

/** How many of a combo one line may take: what can be made, or the cap on a line nothing limits. */
export function comboMaxStock(combo: Pick<POSCombo, "items">, pos?: OversellSettings | null): number {
  return comboCanMake(combo, pos) ?? UNTRACKED_PURCHASE_CAP;
}

/**
 * A combo line's price for its quantity, shared across its parts, with the
 * discount given on top of it (`pos.combo_discount`) as the line's own
 * discount: what createSale will charge.
 */
export function comboCartPricing(item: Pick<POSCartItem, "price" | "quantity" | "lineDiscount" | "combo">, currency: string): ComboPricing | null {
  const combo = item.combo;
  if (!combo) return null;
  return priceCombo({
    mode: combo.priceMode,
    // One combo's price as the catalogue worked it out: a fixed price, already held to its parts (P5).
    price: item.price,
    percentOff: combo.percentOff ?? 0,
    qty: item.quantity,
    parts: combo.items.map((part) => ({ unitPrice: part.price, qtyEach: part.qty })),
    currency,
    extraDiscount: item.lineDiscount && item.lineDiscount.value > 0 ? item.lineDiscount : null,
  });
}

/** "Rice 5 kg · Oil / 2 L × 1": what one combo holds, without prices (P9). */
export function comboPartsLine(items: ReadonlyArray<Pick<POSComboPart, "name" | "qty" | "unit">>): string {
  return items.map((item) => (item.unit.decimals > 0 ? `${item.name} ${item.qty} ${item.unit.symbol}` : `${item.name} × ${item.qty}`)).join(" · ");
}

/**
 * What a cart line offers beside its quantity: a typed price (`pos.price_override`; never on a gift
 * card, never on a combo, P7) and a discount of its own (never on a gift card; on a combo only with
 * `pos.combo_discount`, D3/P12, which no manager's approval stands in for).
 */
export function cartLineOffers(
  item: Pick<POSCartItem, "kind" | "combo">,
  seat: { canOverridePrice: boolean; canDiscountCombos: boolean },
): { priceOverride: boolean; lineDiscount: boolean } {
  return {
    priceOverride: seat.canOverridePrice && item.kind !== "gift_card" && !item.combo,
    lineDiscount: item.kind !== "gift_card" && (!item.combo || seat.canDiscountCombos),
  };
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** What the whole cart takes of each item: its own lines and every combo's parts. */
export function cartDemand(cart: ReadonlyArray<Pick<POSCartItem, "productId" | "variantId" | "quantity" | "combo">>): Map<string, number> {
  const demand = new Map<string, number>();
  const add = (key: string, qty: number) => demand.set(key, round6((demand.get(key) ?? 0) + qty));
  for (const item of cart) {
    if (item.combo) {
      for (const part of item.combo.items) add(itemKey(part.productId, part.variantId), part.qty * item.quantity);
    } else {
      add(itemKey(item.productId, item.variantId), item.quantity);
    }
  }
  return demand;
}

/** An item the cart takes more of than the shelf holds, where a combo takes some of it. */
export interface CartShortage {
  key: string;
  name: string;
  unit: string;
  /** What the cart takes. */
  need: number;
  /** On hand at the branch, as the catalogue last said. */
  onHand: number;
  /** False when the till may sell it below zero: a warning, not a stop. */
  blocking: boolean;
}

/**
 * The items a combo in the cart takes part of, where the cart's whole demand
 * passes what is on hand. Items no combo takes keep the line's own limit
 * (`maxStock`) as before. Items whose stock is not kept never fall short.
 */
export function cartShortages(cart: ReadonlyArray<POSCartItem>, pos?: OversellSettings | null): CartShortage[] {
  const parts = new Map<string, POSComboPart>();
  for (const item of cart) {
    for (const part of item.combo?.items ?? []) {
      const key = itemKey(part.productId, part.variantId);
      const seen = parts.get(key);
      // Lines added at different moments may have read the shelf at different moments: the lower stands.
      if (!seen || part.stock < seen.stock) parts.set(key, part);
    }
  }
  if (parts.size === 0) return [];
  const demand = cartDemand(cart);
  const out: CartShortage[] = [];
  for (const [key, part] of parts) {
    if (!productTracksStock(part)) continue;
    const need = demand.get(key) ?? 0;
    if (need <= part.stock + 1e-9) continue;
    out.push({ key, name: part.name, unit: part.unit.symbol, need, onHand: Math.max(0, part.stock), blocking: partLimits(part, pos) });
  }
  return out;
}

/** The shortage `next` adds over `prev` (an item it takes more of, past the shelf), or null. */
export function newCartShortage(prev: ReadonlyArray<POSCartItem>, next: ReadonlyArray<POSCartItem>, pos?: OversellSettings | null): CartShortage | null {
  const before = cartDemand(prev);
  return cartShortages(next, pos).find((shortage) => shortage.need > (before.get(shortage.key) ?? 0) + 1e-9) ?? null;
}
