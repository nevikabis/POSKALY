/**
 * A product's place in each branch's catalogue, as one pure module the till's
 * list, the scanner, the sale's server pricing and the product form share:
 *
 * - `availableAt`: the branches it is sold at. Empty sells it at every
 *   branch, including ones added later. It only limits selling: the item can
 *   still be bought, stocked, counted and moved anywhere.
 * - `branchPrices`: a branch's own price over the catalogue's. An entry names
 *   one variant, or none for the product itself and for every variant at that
 *   branch; a variant's own entry wins over the every-variant one. An entry
 *   replaces the compare-at price as well (absent = none there).
 */

export const MAX_BRANCH_PRICES = 200;

/** One branch's price as the product stores it. */
export interface BranchPriceLike {
  locationId: unknown;
  variantId?: unknown;
  price: number;
  comparePrice?: number | null;
}

export interface BranchPrice {
  locationId: string;
  /** Null: the product itself, and every variant without its own entry. */
  variantId: string | null;
  price: number;
  comparePrice?: number;
}

const idOf = (value: unknown): string | null => (value === null || value === undefined || value === "" ? null : String(value));

/** Whether the product is sold at the branch. No branch named (a report, a purchase): yes. */
export function isSoldAt(product: { availableAt?: readonly unknown[] | null }, locationId: string | null | undefined): boolean {
  const list = product.availableAt ?? [];
  if (list.length === 0 || !locationId) return true;
  return list.some((id) => String(id) === locationId);
}

/** The branch's price for the product (`variantId` null) or one variant, or null to keep the catalogue's. */
export function branchPriceOf(
  product: { branchPrices?: readonly BranchPriceLike[] | null },
  variantId: string | null | undefined,
  locationId: string | null | undefined,
): { price: number; comparePrice?: number } | null {
  if (!locationId) return null;
  const here = (product.branchPrices ?? []).filter((entry) => idOf(entry.locationId) === locationId && Number.isFinite(entry.price) && entry.price >= 0);
  const own = variantId ? here.find((entry) => idOf(entry.variantId) === variantId) : undefined;
  const hit = own ?? here.find((entry) => idOf(entry.variantId) === null);
  if (!hit) return null;
  return { price: hit.price, ...(typeof hit.comparePrice === "number" && hit.comparePrice >= 0 ? { comparePrice: hit.comparePrice } : {}) };
}

/**
 * The entries a save keeps: well-formed ones whose variant is still the
 * product's (a removed variant takes its branch prices with it; a product
 * without variants keeps only its own). Returns the first branch and variant
 * named twice, which the save refuses.
 */
export function cleanBranchPrices(raw: unknown, variantIds: readonly string[]): { entries: BranchPrice[]; duplicate: BranchPrice | null } {
  const entries: BranchPrice[] = [];
  const seen = new Set<string>();
  let duplicate: BranchPrice | null = null;
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    const entry = item as BranchPriceLike;
    const locationId = idOf(entry.locationId);
    const variantId = idOf(entry.variantId);
    const price = Number(entry.price);
    if (!locationId || !/^[a-f\d]{24}$/i.test(locationId) || !Number.isFinite(price) || price < 0) continue;
    if (variantId && !variantIds.includes(variantId)) continue;
    const comparePrice = entry.comparePrice === null || entry.comparePrice === undefined ? undefined : Number(entry.comparePrice);
    const clean: BranchPrice = {
      locationId,
      variantId,
      price,
      ...(comparePrice !== undefined && Number.isFinite(comparePrice) && comparePrice >= 0 ? { comparePrice } : {}),
    };
    const key = `${locationId}:${variantId ?? ""}`;
    if (seen.has(key)) {
      duplicate ??= clean;
      continue;
    }
    seen.add(key);
    entries.push(clean);
  }
  return { entries, duplicate };
}

/** The branch ids a list names, once each, in order (well-formed ids only). */
export function cleanBranchIds(raw: unknown): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = idOf(item);
    if (id && /^[a-f\d]{24}$/i.test(id) && !out.includes(id)) out.push(id);
  }
  return out;
}
