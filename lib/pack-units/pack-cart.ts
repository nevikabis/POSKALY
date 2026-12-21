import { packUnitPrice, wholePacks } from "@/lib/till-core/pack-units";
import { modifiedUnitPrice } from "@/lib/pos/restaurant/modifier-price";
import { customerPriceOf, type CustomerPricing } from "@/lib/customers/group-pricing";
import type { POSCartItem, POSCartPack, POSPack, POSProduct, POSUnit, POSVariant } from "@/lib/pos/pos-types";

/**
 * Posmic CG-37 (D-490): a till's cart line in a pack (a carton of 24), client-safe: the web till's add, scan and the line's
 * unit picker use it, so a pack is priced as the server prices it (till-core's `packUnitPrice`): its own price, else
 * the item's price for the customer × factor, the line's options on top per pack. The line counts packs; `packing`
 * keeps the item's own unit, shelf price and stock beside it, so the line can change unit and be re-priced.
 */

/** The packs an item is sold in: a variant's, else a product's without variants. */
export function packsOf(product: Partial<Pick<POSProduct, "packs" | "kind" | "combo">> | null | undefined, variant?: Partial<Pick<POSVariant, "packs">> | null): POSPack[] {
  if (!product || product.kind !== "stock" || product.combo) return [];
  return (variant ? variant.packs : product.packs) ?? [];
}

/** A pack as a cart line keeps it. */
export function cartPackOf(pack: POSPack): POSCartPack {
  return { id: pack.id, name: pack.name, symbol: pack.symbol, decimals: pack.decimals, factor: pack.factor, ...(pack.price !== undefined ? { price: pack.price } : {}) };
}

/** A cart line's id in a pack: the item's line id with the pack's after it (none: the item's own unit). */
export function packLineId(baseId: string, pack: Pick<POSPack, "id"> | null | undefined): string {
  return pack ? `${baseId}~pack:${pack.id}` : baseId;
}

const withoutPackId = (id: string) => id.replace(/~pack:[0-9a-f]{24}$/i, "");

/** One pack's shelf price and its price for the customer, with the line's options on top. */
export function packLinePrices(
  input: { shelfPrice: number; kind: string; groupPrices?: POSCartItem["groupPrices"]; modifiers?: ReadonlyArray<{ priceDelta: number }> | null },
  pack: Pick<POSPack, "factor" | "price"> | null,
  pricing: CustomerPricing | null | undefined,
  currency: string,
): { shelfPrice: number; listPrice: number } {
  const perUnit = customerPriceOf({ listPrice: input.shelfPrice, kind: input.kind, groupPrices: input.groupPrices, pricing, currency }).price;
  const base = pack ? packUnitPrice(perUnit, pack.factor, pack.price, currency) : perUnit;
  const listPrice = input.modifiers?.length ? modifiedUnitPrice(base, input.modifiers.map((modifier) => modifier.priceDelta), currency) : base;
  return { shelfPrice: pack ? packUnitPrice(input.shelfPrice, pack.factor, pack.price, currency) : input.shelfPrice, listPrice };
}

/**
 * The line in another unit (a pack of the item's, or its own unit: null), at one of it: priced again for the customer
 * (a price typed over the old one is dropped), its unit, its stock in whole packs. A line of an item not sold in packs
 * comes back as it was.
 */
export function switchLinePack<T extends POSCartItem>(line: T, pack: POSPack | null, pricing: CustomerPricing | null | undefined, currency: string): T {
  const packing = line.packing;
  if (!packing) return line;
  if ((line.pack?.id ?? null) === (pack?.id ?? null)) return line;
  if (pack && !packing.choices.some((choice) => choice.id === pack.id)) return line;
  const prices = packLinePrices({ shelfPrice: packing.shelfPrice, kind: line.kind, groupPrices: line.groupPrices, modifiers: line.modifiers }, pack, pricing, currency);
  const unit: POSUnit = pack ? { name: pack.name, symbol: pack.symbol, decimals: pack.decimals } : packing.unit;
  const { pack: _old, ...rest } = line;
  return {
    ...rest,
    id: packLineId(withoutPackId(line.id), pack),
    unit,
    quantity: 1,
    price: prices.listPrice,
    listPrice: prices.listPrice,
    shelfPrice: prices.shelfPrice,
    maxStock: pack ? wholePacks(packing.maxStock, pack.factor) : packing.maxStock,
    ...(pack ? { pack: cartPackOf(pack) } : {}),
  } as T;
}

/**
 * The cart after one line changed unit: a line already in that unit takes its quantity (the two merge), else the
 * line changes in place.
 */
export function cartWithLinePack<T extends POSCartItem>(cart: readonly T[], lineId: string, pack: POSPack | null, pricing: CustomerPricing | null | undefined, currency: string): T[] {
  const line = cart.find((entry) => entry.id === lineId);
  if (!line) return [...cart];
  const next = switchLinePack(line, pack, pricing, currency);
  if (next === line) return [...cart];
  const twin = cart.find((entry) => entry.id === next.id && entry !== line);
  if (!twin) return cart.map((entry) => (entry === line ? next : entry));
  return cart.filter((entry) => entry !== line).map((entry) => (entry === twin ? { ...twin, quantity: Math.min(twin.maxStock, twin.quantity + next.quantity) } : entry));
}
