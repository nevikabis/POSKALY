import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";

/**
 * A combo's price, and how it is shared out across its parts
 * (docs/COMBO_PLAN.md §4.3, P4 and P5). Runtime-free: the product form, the
 * till and the sale service all work a combo out with this, so what the
 * owner sees when pricing it and what a sale charges agree.
 *
 * A sale records a combo as one ordinary line per part. Each part's line
 * keeps its own list price as `unit_price`; the customer's saving sits on it
 * as an amount off (`line_discount`, source "combo"), so `unit_price × qty −
 * line discount` is the part's share of the combo's price and every reader
 * built on that (tax, stock cost, loyalty, returns, the reports) works as it
 * does for any line.
 *
 * - The price is worked out for the whole quantity first (price × qty), then
 *   shared: two Family Packs at 380 cost 760, not 2 × a rounded share.
 * - The saving (the parts' total − the combo's price) is what is shared, in
 *   proportion to each part's list total, with `allocateMoney`: the shares are
 *   amounts the currency can hold and always add up to the saving, the odd
 *   cent going to the dearest part. A part at 0 (a free bag) takes none.
 * - A fixed price is never more than the parts bought separately (P5): if the
 *   parts got cheaper since, the combo sells at their total and saves nothing.
 * - A percent-off combo is priced from today's part prices every time.
 * - A discount given on top of the combo's price (`pos.combo_discount`, D3)
 *   comes off what the combos cost and is shared the same way, by what each
 *   part costs after the saving. It sits on the part's line beside the
 *   saving (`extra`), so a report can tell the offer from the discount.
 *
 * Tax is not this module's business: a price is tax-inclusive or not as the
 * business's prices are, and the tax engine treats each part's line as it
 * treats any line.
 */

export const COMBO_PRICE_MODES = ["fixed", "percent_off"] as const;
export type ComboPriceMode = (typeof COMBO_PRICE_MODES)[number];

/** Places a percent off may carry: 12.5% yes, 12.345% no. */
export const COMBO_PERCENT_PLACES = 2;

/** One part of a combo, as priced: its list price per unit, and how many units one combo holds. */
export interface ComboPricingPart {
  unitPrice: number;
  /** Units of this part in ONE combo (2 L, 5 kg, 3 bars). */
  qtyEach: number;
}

export interface ComboPricingInput {
  mode: ComboPriceMode;
  /** The combo's fixed price for one combo (`fixed`). */
  price?: number | null;
  /** Percent off the parts' total (`percent_off`), 0–100 exclusive. */
  percentOff?: number | null;
  /** Combos sold; a whole number. */
  qty: number;
  parts: readonly ComboPricingPart[];
  currency: string;
  /** A discount on top of the combo's price, for the whole quantity: a percent of it, or an amount. */
  extraDiscount?: { type: "percent" | "amount"; value: number } | null;
}

export interface ComboPricedPart {
  /** Units of this part sold: `qtyEach × qty`. */
  qty: number;
  /** `unitPrice × qty`, the part's line before the saving. */
  gross: number;
  /** The part's share of the saving. */
  saving: number;
  /** The part's share of the extra discount (0 without one). */
  extra: number;
  /** `gross − saving − extra`: what the customer pays for this part. */
  net: number;
}

export interface ComboPricing {
  /** The parts bought separately, for the whole quantity. */
  listTotal: number;
  /** What the combos cost the customer, for the whole quantity. */
  total: number;
  /** `listTotal − total`, never below 0. */
  saving: number;
  /** The extra discount on top, for the whole quantity: the customer pays `total − extra`. */
  extra: number;
  /** A fixed price above the parts' total was cut to it (P5). */
  capped: boolean;
  parts: ComboPricedPart[];
}

const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
/** Six places, as a sale keeps amounts per unit: 300 − 46.67 is 253.33, not 253.32999999999998. */
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** The parts' list total for `qty` combos, rounded to the currency. */
export function comboListTotal(parts: readonly ComboPricingPart[], qty: number, currency: string): number {
  return quantizeToCurrency(
    parts.reduce((sum, part) => sum + Math.max(0, finite(part.unitPrice)) * Math.max(0, finite(part.qtyEach)) * qty, 0),
    currency,
  );
}

/** What a percent-off combo costs when its parts total `listTotal`. */
export function percentOffPrice(listTotal: number, percentOff: number, currency: string): number {
  const percent = Math.min(100, Math.max(0, finite(percentOff)));
  return Math.max(0, quantizeToCurrency((listTotal * (100 - percent)) / 100, currency));
}

/**
 * The price of `qty` combos and each part's share of it. Pure: the caller
 * reads the parts' prices (the branch's, at a sale) and the combo's settings.
 */
export function priceCombo(input: ComboPricingInput): ComboPricing {
  const { currency } = input;
  const qty = Math.max(0, finite(input.qty));
  const lines = input.parts.map((part) => {
    const lineQty = round6(Math.max(0, finite(part.qtyEach)) * qty);
    return { qty: lineQty, gross: round6(Math.max(0, finite(part.unitPrice)) * lineQty) };
  });
  const listTotal = quantizeToCurrency(
    lines.reduce((sum, line) => sum + line.gross, 0),
    currency,
  );

  let total: number;
  let capped = false;
  if (input.mode === "percent_off") {
    total = percentOffPrice(listTotal, finite(input.percentOff), currency);
  } else {
    const asked = Math.max(0, quantizeToCurrency(finite(input.price) * qty, currency));
    capped = asked > listTotal;
    total = capped ? listTotal : asked;
  }
  const saving = Math.max(0, quantizeToCurrency(listTotal - total, currency));
  const savings = shareOut(saving, lines.map((line) => line.gross), currency);
  const afterSaving = lines.map((line, index) => Math.max(0, round6(line.gross - savings[index]!)));
  const extra = extraOf(total, input.extraDiscount, currency);
  const extras = shareOut(extra, afterSaving, currency);

  return {
    listTotal,
    total,
    saving,
    extra,
    capped,
    parts: lines.map((line, index) => ({
      qty: line.qty,
      gross: line.gross,
      saving: savings[index]!,
      extra: extras[index]!,
      net: Math.max(0, round6(afterSaving[index]! - extras[index]!)),
    })),
  };
}

/** A discount on `total`: a percent of it or an amount, never more than it, in what the currency holds. */
function extraOf(total: number, discount: ComboPricingInput["extraDiscount"], currency: string): number {
  if (!discount) return 0;
  const value = Math.max(0, finite(discount.value));
  const amount = discount.type === "percent" ? (total * Math.min(value, 100)) / 100 : value;
  return Math.min(total, Math.max(0, quantizeToCurrency(amount, currency)));
}

/**
 * `amount` shared by `weights` with `allocateMoney`. A share never takes more
 * off a line than the line is: a part worth less than a cent could round up
 * past itself. Its excess goes to the heaviest line.
 */
function shareOut(amount: number, weights: readonly number[], currency: string): number[] {
  if (!(amount > 0)) return weights.map(() => 0);
  const shares = allocateMoney(amount, [...weights], currency);
  let excess = 0;
  for (let index = 0; index < shares.length; index += 1) {
    const room = quantizeToCurrency(weights[index]!, currency);
    if (shares[index]! > room) {
      excess += shares[index]! - room;
      shares[index] = room;
    }
  }
  if (excess > 0 && weights.length > 0) {
    const heaviest = weights.reduce((best, weight, index) => (weight > weights[best]! ? index : best), 0);
    shares[heaviest] = quantizeToCurrency(shares[heaviest]! + excess, currency);
  }
  return shares;
}

/**
 * What one combo costs the business, from its parts' costs, or null when a
 * part's cost is unknown (an unknown is never 0, lib/products/item-cost.ts).
 */
export function comboCostTotal(parts: ReadonlyArray<{ unitCost?: number | null; qtyEach: number }>): number | null {
  let total = 0;
  for (const part of parts) {
    if (typeof part.unitCost !== "number" || !Number.isFinite(part.unitCost)) return null;
    total += part.unitCost * Math.max(0, finite(part.qtyEach));
  }
  return round6(total);
}
