import { quantizeToCurrency } from "@/lib/intl/money";
import { modifiedUnitPrice } from "@/lib/pos/restaurant/modifier-price";
import { packUnitPrice } from "@/lib/till-core/pack-units"; // Posmic CG-37 (D-490)

/**
 * Customer group pricing, as ONE pure module the till, the back-office
 * invoice and the sale's server pricing share, so the price on screen is the
 * price the server charges (client-safe: no model imports).
 *
 * A customer in a group pays, for a sellable item whose branch-resolved price
 * is P:
 *  1. the product's own price for the group (its "price list"): a variant's
 *     own entry wins over the every-variant one (`variantId` null), the way
 *     `branchPrices` resolve (lib/products/branch-catalog.ts);
 *  2. else, when the group takes a discount, P less that % (to the currency's
 *     smallest unit);
 *  3. else P.
 * Never for a gift card (it is sold at its value). No customer, a walk-in or
 * a customer in no group: P.
 *
 * The result is the item's catalogue price FOR THAT CUSTOMER, not a discount:
 * it needs no `pos.discount`, does not count against Settings → POS's
 * discount cap, and a till sending it is not a price override. Line and sale
 * discounts still apply on top.
 */

export const MAX_GROUP_PRICES = 200;

/** The most a group takes off: 100% (free) is allowed, more is not. */
export const MAX_GROUP_DISCOUNT_PERCENT = 100;

/** One group's price as the product stores it. */
export interface GroupPriceLike {
  groupId: unknown;
  variantId?: unknown;
  price: number;
}

export interface GroupPrice {
  groupId: string;
  /** Null: the product itself, and every variant without its own entry. */
  variantId: string | null;
  price: number;
}

/** One sellable item's price for a group, already resolved to its variant. */
export interface ItemGroupPrice {
  groupId: string;
  price: number;
}

/** What pricing needs of the customer: their group and its discount. */
export interface CustomerPricing {
  groupId: string | null;
  discountPercent: number;
}

export type CustomerPriceSource = "list" | "group_price" | "group_discount";

const idOf = (value: unknown): string | null => (value === null || value === undefined || value === "" ? null : String(value));
const OBJECT_ID = /^[a-f\d]{24}$/i;

/** A group discount as stored: 0–100, at most 2 decimals; anything else is 0. */
export function normalizeGroupDiscountPercent(value: unknown): number {
  const pct = Number(value);
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  if (pct >= MAX_GROUP_DISCOUNT_PERCENT) return MAX_GROUP_DISCOUNT_PERCENT;
  return Math.round(pct * 100) / 100;
}

/** Whether a % is one a group may take (0–100, at most 2 decimals). */
export function isGroupDiscountPercent(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_GROUP_DISCOUNT_PERCENT) return false;
  return Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
}

/** The pricing a customer (or none) sells at. */
export function customerPricingOf(
  customer: { groupId?: string | null; groupDiscountPercent?: number | null } | null | undefined,
): CustomerPricing | null {
  const groupId = idOf(customer?.groupId);
  if (!groupId) return null;
  return { groupId, discountPercent: normalizeGroupDiscountPercent(customer?.groupDiscountPercent) };
}

/** A stable key for a pricing (to re-price when it changes, not when the customer object is rebuilt). */
export function customerPricingKey(pricing: CustomerPricing | null | undefined): string {
  return pricing?.groupId ? `${pricing.groupId}:${pricing.discountPercent}` : "";
}

/**
 * The product's group prices that apply to the product itself (`variantId`
 * null) or to one variant: the variant's own entry over the every-variant one,
 * one per group.
 */
export function itemGroupPrices(
  product: { groupPrices?: readonly GroupPriceLike[] | null },
  variantId: string | null | undefined,
): ItemGroupPrice[] {
  const valid = (product.groupPrices ?? []).filter((entry) => idOf(entry.groupId) && Number.isFinite(entry.price) && entry.price >= 0);
  const byGroup = new Map<string, number>();
  for (const entry of valid) {
    if (idOf(entry.variantId) === null && !byGroup.has(idOf(entry.groupId)!)) byGroup.set(idOf(entry.groupId)!, entry.price);
  }
  if (variantId) {
    for (const entry of valid) if (idOf(entry.variantId) === variantId) byGroup.set(idOf(entry.groupId)!, entry.price);
  }
  return [...byGroup].map(([groupId, price]) => ({ groupId, price }));
}

/**
 * What a customer pays for one unit of an item whose branch-resolved price is
 * `listPrice`, and why (precedence in the module comment). A gift card sells
 * at its value and a combo at its own price, itself an offer (docs/COMBO_PLAN.md P6).
 */
export function customerPriceOf(input: {
  listPrice: number;
  kind?: string | null;
  groupPrices?: readonly ItemGroupPrice[] | null;
  pricing: CustomerPricing | null | undefined;
  currency: string;
}): { price: number; source: CustomerPriceSource } {
  const { listPrice, pricing } = input;
  if (input.kind === "gift_card" || input.kind === "combo" || !pricing?.groupId) return { price: listPrice, source: "list" };
  const own = (input.groupPrices ?? []).find((entry) => entry.groupId === pricing.groupId);
  if (own && Number.isFinite(own.price) && own.price >= 0) return { price: quantizeToCurrency(own.price, input.currency), source: "group_price" };
  const pct = normalizeGroupDiscountPercent(pricing.discountPercent);
  if (pct > 0) {
    // (100 − pct) / 100 keeps 10.00 × 90% at 9 rather than 8.999…: one multiplication on whole hundredths.
    return { price: quantizeToCurrency((listPrice * (10_000 - Math.round(pct * 100))) / 10_000, input.currency), source: "group_discount" };
  }
  return { price: listPrice, source: "list" };
}

/** A line the till or the invoice form holds, as far as re-pricing is concerned. */
export interface RepriceableLine {
  kind?: string | null;
  /** What is charged per unit. */
  price: number;
  /** The catalogue's price for this customer: `price` differs only when the cashier typed one over it. */
  listPrice: number;
  /** The branch's price before group pricing; absent on a line priced before group pricing existed (= listPrice). */
  shelfPrice?: number;
  groupPrices?: readonly ItemGroupPrice[] | null;
  /** rst-t1: a restaurant line's options; their changes sit on top of the customer's price. */
  modifiers?: ReadonlyArray<{ priceDelta: number }> | null;
  /** Posmic CG-37 (D-490): sold in a pack (its factor and own price) and the item's own shelf price per unit. */
  pack?: { factor: number; price?: number | null } | null;
  packing?: { shelfPrice: number } | null;
}

/**
 * The line priced for a customer (or none): `listPrice` becomes their price,
 * `price` follows unless the cashier typed one over it. A gift card and a
 * combo stay as they are. The same object comes back when nothing moves.
 */
export function repriceLine<T extends RepriceableLine>(line: T, pricing: CustomerPricing | null | undefined, currency: string): T {
  if (line.kind === "gift_card" || line.kind === "combo") return line;
  // Posmic CG-37 (D-490): a pack is priced from the item's own price for the customer × factor (or its own price).
  if (line.pack && line.packing) {
    const perUnit = customerPriceOf({ listPrice: line.packing.shelfPrice, kind: line.kind, groupPrices: line.groupPrices, pricing, currency }).price;
    const packShelf = packUnitPrice(line.packing.shelfPrice, line.pack.factor, line.pack.price, currency);
    const packBase = packUnitPrice(perUnit, line.pack.factor, line.pack.price, currency);
    const packNext = line.modifiers?.length ? modifiedUnitPrice(packBase, line.modifiers.map((modifier) => modifier.priceDelta), currency) : packBase;
    const packPrice = line.price !== line.listPrice ? line.price : packNext;
    if (packNext === line.listPrice && packPrice === line.price && line.shelfPrice === packShelf) return line;
    return { ...line, shelfPrice: packShelf, listPrice: packNext, price: packPrice };
  }
  const shelfPrice = typeof line.shelfPrice === "number" ? line.shelfPrice : line.listPrice;
  const customerPrice = customerPriceOf({ listPrice: shelfPrice, kind: line.kind, groupPrices: line.groupPrices, pricing, currency }).price;
  const next = line.modifiers?.length ? modifiedUnitPrice(customerPrice, line.modifiers.map((modifier) => modifier.priceDelta), currency) : customerPrice;
  const overridden = line.price !== line.listPrice;
  const price = overridden ? line.price : next;
  if (next === line.listPrice && price === line.price && line.shelfPrice === shelfPrice) return line;
  return { ...line, shelfPrice, listPrice: next, price };
}

/** Every line re-priced; the same array back when nothing moved. */
export function repriceLines<T extends RepriceableLine>(lines: T[], pricing: CustomerPricing | null | undefined, currency: string): T[] {
  let changed = false;
  const next = lines.map((line) => {
    const priced = repriceLine(line, pricing, currency);
    if (priced !== line) changed = true;
    return priced;
  });
  return changed ? next : lines;
}

/**
 * The entries a save keeps: well-formed ones whose variant is still the
 * product's and whose group still exists (when `groupIds` is given). A removed
 * variant or group takes its prices with it. Returns the first group and
 * variant named twice, which the save refuses.
 */
export function cleanGroupPrices(
  raw: unknown,
  variantIds: readonly string[],
  groupIds?: ReadonlySet<string> | null,
): { entries: GroupPrice[]; duplicate: GroupPrice | null } {
  const entries: GroupPrice[] = [];
  const seen = new Set<string>();
  let duplicate: GroupPrice | null = null;
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    const entry = item as GroupPriceLike;
    const groupId = idOf(entry.groupId);
    const variantId = idOf(entry.variantId);
    const price = Number(entry.price);
    if (!groupId || !OBJECT_ID.test(groupId) || !Number.isFinite(price) || price < 0) continue;
    if (groupIds && !groupIds.has(groupId)) continue;
    if (variantId && !variantIds.includes(variantId)) continue;
    const clean: GroupPrice = { groupId, variantId, price };
    const key = `${groupId}:${variantId ?? ""}`;
    if (seen.has(key)) {
      duplicate ??= clean;
      continue;
    }
    seen.add(key);
    entries.push(clean);
  }
  return { entries, duplicate };
}
