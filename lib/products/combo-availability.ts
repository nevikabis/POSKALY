import { productAllowsOversell, type StockPolicySource } from "@/lib/products/stock-policy";

/**
 * How many of a combo can be made from what its parts have on the shelf
 * (docs/COMBO_PLAN.md §4.5, P1). A combo holds no stock of its own: one
 * Family Pack takes 5 kg of rice, a 2 L oil and 1 kg of meat, so with 3 kg of
 * meat on hand 3 can be made, whatever the rice says.
 *
 * - Each part allows `floor(on hand ÷ qty in one combo)` combos; the combo
 *   is the smallest of those.
 * - A part whose stock is no limit (a service, a product that does not track
 *   stock, one the till may sell below zero: lib/products/stock-policy.ts)
 *   does not hold the combo back. A combo none of whose parts limit it can
 *   always be made: `null`.
 * - A part that is not sold any more (archived, or a draft) makes the combo
 *   unsellable: 0 (P11).
 *
 * Runtime-free: the product list, the till's tiles and the sale's guards
 * read the same answer. The caller reads the on hand where the combo is sold
 * (one branch's levels; never the sum across branches, where the rice may be
 * at one and the meat at another).
 */

export interface ComboAvailabilityPart {
  /** Units of the part one combo holds. */
  qtyEach: number;
  /** On hand where the combo is being made. */
  available: number;
  /** Whether its stock can hold the combo back: {@link comboPartLimits}. */
  limits: boolean;
  /** False for a part no longer sold (archived or draft). */
  sellable?: boolean;
}

/** Whether a part's stock can hold a combo back. */
export function comboPartLimits(part: StockPolicySource | null | undefined): boolean {
  return !productAllowsOversell(part);
}

/** Whole combos `available` allows when one takes `qtyEach`; floating noise (0.9 ÷ 0.3) does not cost a combo. */
function wholeCombos(available: number, qtyEach: number): number {
  if (!(available > 0)) return 0;
  return Math.max(0, Math.floor(Number((available / qtyEach).toPrecision(12))));
}

/** How many combos the parts allow; `null` when stock limits none of them. */
export function combosMakeable(parts: readonly ComboAvailabilityPart[]): number | null {
  if (parts.some((part) => part.sellable === false)) return 0;
  let least: number | null = null;
  for (const part of parts) {
    if (!part.limits || !(part.qtyEach > 0)) continue;
    const allowed = wholeCombos(Number(part.available) || 0, part.qtyEach);
    least = least === null ? allowed : Math.min(least, allowed);
  }
  return least;
}

/**
 * The part that holds the combo back most (the first such), or -1 when none
 * does: what a shortage message names ("Family Pack: 3 kg of meat on hand").
 */
export function limitingComboPart(parts: readonly ComboAvailabilityPart[]): number {
  const unsold = parts.findIndex((part) => part.sellable === false);
  if (unsold >= 0) return unsold;
  let index = -1;
  let least = Infinity;
  parts.forEach((part, at) => {
    if (!part.limits || !(part.qtyEach > 0)) return;
    const allowed = wholeCombos(Number(part.available) || 0, part.qtyEach);
    if (allowed < least) {
      least = allowed;
      index = at;
    }
  });
  return index;
}

/**
 * Combos across several branches, each making its own from its own shelves:
 * the branches' figures added up. `branches` holds the same parts once per
 * branch, each with that branch's on hand. `null` when stock limits none of
 * the parts, 0 when one is no longer sold, whatever the branches hold.
 */
export function combosMakeableAcross(branches: ReadonlyArray<readonly ComboAvailabilityPart[]>, parts: readonly ComboAvailabilityPart[]): number | null {
  if (parts.some((part) => part.sellable === false)) return 0;
  if (!parts.some((part) => part.limits && part.qtyEach > 0)) return null;
  return branches.reduce((sum, branch) => sum + (combosMakeable(branch) ?? 0), 0);
}
