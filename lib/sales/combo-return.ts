import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import { roundQuantity } from "@/lib/inventory/stock-math";

/**
 * A combo taken back (docs/COMBO_PLAN.md §4.6, D2 and P10). Runtime-free: the
 * return dialog previews with it what `returnSale` refunds.
 *
 * - **Whole combos only (D2).** A return takes k whole combos back: every one
 *   of its parts, each `k × qtyEach`, k at most what has not come back yet.
 *   No part comes back on its own, and no setting changes that. Each part
 *   still has its own condition (P10): a leaking bottle stays off the shelf.
 * - **The money.** k combos of the R still out refund k/R of what is left to
 *   refund on them (the parts' net and tax, less what earlier returns gave
 *   back), worked out for the combos as a whole and then shared across the
 *   parts with `allocateMoney`: one Family Pack of two at 760 gives back
 *   exactly 380, never 380.01. Each part keeps its own tax, k/R of what is
 *   left of it. The last return takes all that is left, so two returns of one
 *   add up to what was paid to the cent.
 */

/** One part of a combo as a return reads it: what is left of its line. */
export interface ComboPartLeft {
  saleLineId: string;
  /** What is left to refund of the line's net (its taxable base when taxed). */
  net: number;
  /** What is left to refund of the line's tax. */
  tax: number;
}

/** What `take` of the `left` combos still out refund in all: the dialog's preview, the sum of `comboReturnMoney`. */
export function comboRefundTotal(moneyLeft: number, take: number, left: number, currency: string): number {
  if (!(take > 0) || !(left > 0)) return 0;
  if (take >= left) return quantizeToCurrency(Math.max(0, moneyLeft), currency);
  return quantizeToCurrency(Math.max(0, (moneyLeft * take) / left), currency);
}

/** Each part's refund for `take` of the `left` combos still out (`left` ≥ `take`). */
export function comboReturnMoney(
  parts: readonly ComboPartLeft[],
  take: number,
  left: number,
  currency: string,
): Array<{ saleLineId: string; amount: number; tax: number }> {
  const q = (value: number) => quantizeToCurrency(Math.max(0, value), currency);
  if (take >= left) return parts.map((part) => ({ saleLineId: part.saleLineId, amount: q(part.net), tax: q(part.tax) }));
  const taxes = parts.map((part) => q((part.tax * take) / left));
  const total = comboRefundTotal(
    parts.reduce((sum, part) => sum + part.net + part.tax, 0),
    take,
    left,
    currency,
  );
  const taxTotal = taxes.reduce((sum, tax) => sum + tax, 0);
  const amounts = allocateMoney(
    q(total - taxTotal),
    parts.map((part) => Math.max(0, part.net)),
    currency,
  );
  return parts.map((part, index) => ({ saleLineId: part.saleLineId, amount: amounts[index]!, tax: taxes[index]! }));
}

/** How many whole combos `qty` of a part holding `qtyEach` a combo is; null when it is not a whole number. */
export function wholeCombosOf(qty: number, qtyEach: number): number | null {
  if (!(qtyEach > 0) || !(qty > 0)) return null;
  const count = qty / qtyEach;
  const whole = Math.round(count);
  return whole >= 1 && Math.abs(count - whole) < 1e-6 ? whole : null;
}

/** A part's quantity for `take` combos, at the quantity scale. */
export function partQtyFor(take: number, qtyEach: number): number {
  return roundQuantity(take * qtyEach);
}

/** A return's line as a receipt or a page lists it, with the sale line it names. */
export interface ReturnedLineLike {
  saleLineId?: string;
  name: string;
  qty: number;
  condition: string;
}

export type ReturnedRow<L extends ReturnedLineLike> =
  | { kind: "line"; line: L }
  | { kind: "combo"; comboId: string; name: string; qty: number; parts: L[] };

/**
 * A return's lines as printed (P9 on the return slip): each combo once, as
 * "Family Pack × 1", its parts under it; the other lines as they are. A part
 * names its combo through its sale line.
 */
export function groupReturnedLines<L extends ReturnedLineLike>(
  lines: readonly L[],
  saleLines: ReadonlyArray<{ id: string; comboId?: string | null; comboQtyEach?: number | null }>,
  combos: ReadonlyArray<{ id: string; name: string }>,
): Array<ReturnedRow<L>> {
  const partOf = new Map(saleLines.filter((line) => line.comboId).map((line) => [line.id, line]));
  const nameOf = new Map(combos.map((combo) => [combo.id, combo.name]));
  const rows: Array<ReturnedRow<L>> = [];
  const groups = new Map<string, Extract<ReturnedRow<L>, { kind: "combo" }>>();
  for (const line of lines) {
    const part = line.saleLineId ? partOf.get(line.saleLineId) : undefined;
    const comboId = part?.comboId ?? null;
    if (!part || !comboId || !nameOf.has(comboId)) {
      rows.push({ kind: "line", line });
      continue;
    }
    let group = groups.get(comboId);
    if (!group) {
      group = { kind: "combo", comboId, name: nameOf.get(comboId)!, qty: wholeCombosOf(line.qty, part.comboQtyEach ?? 0) ?? 0, parts: [] };
      groups.set(comboId, group);
      rows.push(group);
    }
    group.parts.push(line);
  }
  return rows;
}
