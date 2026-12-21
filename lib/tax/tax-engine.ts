import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";

/**
 * Tax, worked out line by line — main-app's engine, unchanged in behaviour.
 *
 * Every line carries its own rate (a fraction: the effective rate of the tax
 * group its product resolves to, lib/tax/tax-groups.ts; 0 for a tax-free
 * line). Each line's share of any document-wide discount comes off it first —
 * tax is charged on what the customer pays — then its own rate applies.
 *
 * Prices may also already include the tax (`general.pricesIncludeTax`). Then
 * the tax is the part of each line's price that is tax:
 * `price − price / (1 + rate)`, and nothing is added on top.
 *
 * A line may also owe a fixed amount whatever its price (G4, `fixed`: a levy
 * per unit, already times the quantity). A discount never lowers it; with
 * tax-inclusive prices it is taken out of the price before the percent part:
 * `base = (price − fixed) / (1 + rate)`.
 *
 * Rounding: by default (`document`) each line's tax is worked out unrounded,
 * the document's total is rounded once and shared back over the lines in
 * proportion. `line` rounds each line's tax on its own and adds them up.
 *
 * Pure and client-safe: the till's screen, the sale and purchase services
 * and every report that re-prices a document agree because they all call this.
 */

export interface TaxLine {
  /** What the line sells for before any document-wide discount. */
  amount: number;
  /** The line's rate, as a fraction (0.08 is 8%). */
  rate: number;
  /** The line's fixed tax (G4): a fixed rate's amount per unit times the quantity. */
  fixed?: number;
  /**
   * This line's own share of the document-wide discount, when the caller
   * knows it. Absent, the discount is shared by what each line sells for.
   */
  discount?: number;
}

export interface TaxResult {
  /** The tax on the whole document, in what the currency can hold. */
  tax: number;
  /** Each line's tax; they add up to `tax`. */
  lineTaxes: number[];
  /** Each line's share of the document-wide discount. */
  lineDiscounts: number[];
  inclusive: boolean;
}

const positive = (value: unknown) => {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
};

export function computeTax(params: {
  lines: TaxLine[];
  /** The document-wide discount on goods (the till's sale discount). */
  discount?: number;
  /** Prices already include the tax. */
  inclusive?: boolean;
  currency: string;
  rounding?: TaxRoundingMode;
}): TaxResult {
  const currency = params.currency || "USD";
  const q = (value: number) => quantizeToCurrency(value, currency);
  const inclusive = Boolean(params.inclusive);
  const amounts = params.lines.map((line) => q(positive(line.amount)));
  const goods = q(amounts.reduce((sum, value) => sum + value, 0));
  const discount = Math.min(goods, q(positive(params.discount)));

  const named = params.lines.every((line) => typeof line.discount === "number");
  const lineDiscounts = named
    ? params.lines.map((line, index) => Math.min(amounts[index]!, q(positive(line.discount))))
    : discount > 0
      ? allocateMoney(discount, amounts, currency)
      : amounts.map(() => 0);

  const raw = params.lines.map((line, index) => {
    const base = Math.max(0, amounts[index]! - lineDiscounts[index]!);
    const rate = positive(line.rate);
    const fixed = positive(line.fixed);
    if (!inclusive) return base * rate + fixed;
    // The fixed part first, then the percent part of what is left; never more than the line.
    return base - Math.max(0, base - fixed) / (1 + rate);
  });

  if (params.rounding === "line") {
    const lineTaxes = raw.map(q);
    const tax = q(lineTaxes.reduce((sum, value) => sum + value, 0));
    return { tax, lineTaxes, lineDiscounts, inclusive };
  }

  const tax = q(raw.reduce((sum, value) => sum + value, 0));
  const lineTaxes = tax > 0 ? allocateMoney(tax, raw, currency) : raw.map(() => 0);
  return { tax, lineTaxes, lineDiscounts, inclusive };
}
