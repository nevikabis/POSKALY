/**
 * BT Wave 2 Lane E2 Electronics (D-749): the pure rules behind the till's device tools: the RAM and storage filter, the
 * accessories that fit a device (the model's list and D-774's `compatible_with` links, merged), and the order of the
 * cart's cross-sell suggestions. No database here (unit tested).
 */

/** The two facets the till filters phones by (the electronics template's keys, D-770; fixed once made). */
export const TILL_FACET_KEYS = ["ram_gb", "storage_gb"] as const;
export type TillFacetKey = (typeof TILL_FACET_KEYS)[number];

/** At most this many values offered per facet. */
export const TILL_FACET_VALUES = 30;
/** At most this many suggestions under the sale's lines. */
export const CART_SUGGESTION_LIMIT = 8;
/** At most this many cart items asked about at once. */
export const CART_SUGGESTION_ITEMS = 60;

export interface TillFacetChoice {
  /** RAM: this many GB or more. */
  ramGb?: number | null;
  /** Storage: exactly this many GB (a phone is sold by its storage: 128 and 256 are different phones). */
  storageGb?: number | null;
}

export interface TillSpecFilter {
  key: string;
  min?: number | null;
  max?: number | null;
}

/** The finder's conditions for the till's chips: RAM at least, storage exactly; none for a chip not chosen. */
export function tillFacetFilters(choice: TillFacetChoice, presentKeys: ReadonlySet<string>): TillSpecFilter[] {
  const filters: TillSpecFilter[] = [];
  const positive = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (positive(choice.ramGb) && presentKeys.has("ram_gb")) filters.push({ key: "ram_gb", min: choice.ramGb });
  if (positive(choice.storageGb) && presentKeys.has("storage_gb")) filters.push({ key: "storage_gb", min: choice.storageGb, max: choice.storageGb });
  return filters;
}

/** A facet's values as offered: distinct positive numbers, smallest first, at most `TILL_FACET_VALUES`. */
export function facetValues(raw: ReadonlyArray<unknown>): number[] {
  const seen = new Set<number>();
  for (const value of raw) {
    const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
    if (Number.isFinite(number) && number > 0) seen.add(Number(number.toFixed(4)));
  }
  return [...seen].sort((a, b) => a - b).slice(0, TILL_FACET_VALUES);
}

export type AccessorySource = "model" | "product" | "both";

export interface MergeableAccessory {
  productId: string;
  name: string;
  stockHere: number | null;
}

/**
 * The model's accessories and the device's `compatible_with` links as one list: each product once (`both` when listed by
 * the two), those in stock here first, then by name and id. The device's own SKUs are never its accessories.
 */
export function mergeAccessories<T extends MergeableAccessory>(byModel: readonly T[], byRelation: readonly T[], deviceIds: ReadonlySet<string>): Array<T & { source: AccessorySource }> {
  const merged = new Map<string, T & { source: AccessorySource }>();
  for (const item of byModel) if (!deviceIds.has(item.productId)) merged.set(item.productId, { ...item, source: "model" });
  for (const item of byRelation) {
    if (deviceIds.has(item.productId)) continue;
    const known = merged.get(item.productId);
    merged.set(item.productId, known ? { ...known, source: "both" } : { ...item, source: "product" });
  }
  return [...merged.values()].sort(
    (a, b) => Number((b.stockHere ?? 0) > 0) - Number((a.stockHere ?? 0) > 0) || a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId),
  );
}

/** A link's other end, from the device's side (relations store a symmetric pair once, the smaller id first). */
export function otherEnd(link: { productId: string; relatedProductId: string }, deviceIds: ReadonlySet<string>): string | null {
  const left = deviceIds.has(link.productId);
  const right = deviceIds.has(link.relatedProductId);
  if (left && !right) return link.relatedProductId;
  if (right && !left) return link.productId;
  return null;
}

export interface CrossSellLinkRow {
  productId: string;
  suggestedId: string;
  sort: number;
}

/**
 * The cart's suggestions in the order the till shows them: the latest-added item's first (in the owner's order), then the
 * item before it…; each suggested product once (for the latest item that suggests it), none already in the cart.
 */
export function orderCartSuggestions(cartIds: readonly string[], links: readonly CrossSellLinkRow[]): Array<{ productId: string; forProductId: string }> {
  const inCart = new Set(cartIds);
  const byItem = new Map<string, CrossSellLinkRow[]>();
  for (const link of links) {
    const list = byItem.get(link.productId) ?? [];
    list.push(link);
    byItem.set(link.productId, list);
  }
  const seen = new Set<string>();
  const out: Array<{ productId: string; forProductId: string }> = [];
  const order = [...new Set([...cartIds].reverse())];
  for (const itemId of order) {
    const list = (byItem.get(itemId) ?? []).slice().sort((a, b) => a.sort - b.sort);
    for (const link of list) {
      if (inCart.has(link.suggestedId) || seen.has(link.suggestedId)) continue;
      seen.add(link.suggestedId);
      out.push({ productId: link.suggestedId, forProductId: itemId });
    }
  }
  return out;
}

/** In stock for a suggestion: a stock item with some available here; an item whose stock is not counted always is. */
export function suggestable(item: { countsStock: boolean; stockHere: number }): boolean {
  return !item.countsStock || item.stockHere > 0;
}
