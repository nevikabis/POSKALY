import { allocateMoney, quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";
import { computeDocumentTax, type DocumentTaxResult } from "@/lib/tax/document-tax";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * A sale's money — main-app's `calculatePOSOrderTotals` and `posStoredSale`
 * (lib/pos/order-totals.ts there), carried over to tax groups. The till's
 * screen, the sale service (T1) and the back-office invoice all work a sale
 * out with these, so what the cashier sees and what is stored agree.
 *
 * Tax is charged on what the customer actually pays — after the line
 * discounts AND the sale discount — each line at its own group's rate
 * (resolved by lib/tax/tax-resolution.ts; null = tax-free).
 *
 * With `pricesIncludeTax` the shelf prices already contain the tax: the total
 * is what the shelf says, and `tax` is the part of it that is tax. A
 * tax-exempt sale charges none — and with tax-inclusive prices, the tax
 * inside them comes off the total.
 *
 * The discount comes from its type and value only: a client never nudges it.
 */

export interface SaleLineDiscount {
  type: "percent" | "amount";
  value: number;
  amount?: number;
  /**
   * "combo": a combo's part (docs/COMBO_PLAN.md §4.2). Its amount is the
   * part's share of the combo's saving, an offer and not a discount anyone
   * gave, plus `extra`, its share of a discount given on top.
   * "promotion": an automatic offer's (docs/CRM_PLAN.md P41), an amount
   * nobody gave either: `promotionId` names it, `label` as the receipt did.
   */
  source?: "combo" | "promotion";
  extra?: number;
  promotionId?: string;
  label?: string;
}

export interface SaleItemInput {
  price: number;
  quantity: number;
  lineDiscount?: SaleLineDiscount | null;
  /** The line's tax group; null or absent for tax-free. */
  group?: ResolvedTaxGroup | null;
  /**
   * False: the sale discount is not shared onto this line (a combo's part,
   * sold by someone without `pos.combo_discount`, P12). Absent: it is.
   */
  takesSaleDiscount?: boolean;
}

/**
 * The part of a line's discount someone gave: all of it, but on a combo's
 * part only what was given on top of the combo's price (`extra`).
 */
export function givenLineDiscount(lineDiscount: SaleLineDiscount | null | undefined): number {
  if (!lineDiscount) return 0;
  if (lineDiscount.source === "combo") return Math.max(0, Number(lineDiscount.extra) || 0);
  if (lineDiscount.source === "promotion") return 0;
  return Number(lineDiscount.value || 0);
}

export interface SaleDiscountInput {
  type: "percent" | "amount";
  value: number;
  amount?: number;
}

/**
 * The money of one line's own discount, rounded to what the currency can
 * hold (10% off a 1255 XOF line is 125.5 francs that do not exist). From
 * main-app's lib/orders/line-discount.ts.
 */
export function computeLineDiscountAmount(
  price: number,
  quantity: number,
  lineDiscount: SaleLineDiscount | undefined | null,
  currency?: string | null,
): number {
  if (!lineDiscount) return 0;
  const lineSubtotal = price * quantity;
  const value = Math.max(0, Number(lineDiscount.value) || 0);
  const amount =
    lineDiscount.type === "percent"
      ? (lineSubtotal * Math.min(value, 100)) / 100
      : Math.min(value, lineSubtotal);
  if (currency) {
    return Math.min(quantizeToCurrency(amount, currency), lineSubtotal);
  }
  if (lineDiscount.type === "percent") {
    return Math.round(amount * 100) / 100;
  }
  return amount;
}

/** Whether a sale carries any discount, on a line or on the whole sale. A combo's own saving is none. */
export function saleHasDiscount(params: {
  items: Array<Pick<SaleItemInput, "lineDiscount">>;
  discount?: Pick<SaleDiscountInput, "value"> | null;
}): boolean {
  return (
    Number(params.discount?.value || 0) > 0 ||
    params.items.some((item) => givenLineDiscount(item.lineDiscount) > 0)
  );
}

export function computeSaleTotals(params: {
  items: SaleItemInput[];
  discount?: SaleDiscountInput | null;
  pricesIncludeTax?: boolean;
  exempt?: boolean;
  rounding?: TaxRoundingMode;
  /** The business currency, which line discounts are rounded to. */
  currency?: string | null;
}) {
  const currency = params.currency || "USD";
  const subtotal = roundMoney(
    params.items.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 0), 0),
  );
  const lineDiscounts = params.items.map((item) =>
    computeLineDiscountAmount(item.price || 0, item.quantity || 0, item.lineDiscount, currency),
  );
  const lineDiscountTotal = roundMoney(lineDiscounts.reduce((sum, value) => sum + value, 0));
  const discountedSubtotal = Math.max(0, roundMoney(subtotal - lineDiscountTotal));

  // P12: lines that take no share of the sale discount are outside what it is worked on.
  const lineAmounts = params.items.map((item, index) => Math.max(0, (item.price || 0) * (item.quantity || 0) - lineDiscounts[index]!));
  const someExcluded = params.items.some((item) => item.takesSaleDiscount === false);
  const discountBase = someExcluded
    ? Math.max(0, roundMoney(lineAmounts.reduce((sum, amount, index) => sum + (params.items[index]!.takesSaleDiscount === false ? 0 : amount), 0)))
    : discountedSubtotal;

  let discountAmount = 0;
  const discount = params.discount;
  if (discount && typeof discount === "object" && discount.value > 0) {
    discountAmount =
      discount.type === "percent"
        ? (discountBase * Math.min(discount.value, 100)) / 100
        : discount.value;
    discountAmount = Math.max(0, Math.min(roundMoney(discountAmount), discountBase));
  }
  // Shared by what each line sells for, the excluded lines weighing nothing.
  const sharedDiscount =
    someExcluded && discountAmount > 0
      ? allocateMoney(
          discountAmount,
          lineAmounts.map((amount, index) => (params.items[index]!.takesSaleDiscount === false ? 0 : quantizeToCurrency(amount, currency))),
          currency,
        )
      : null;

  const inclusive = Boolean(params.pricesIncludeTax);
  const exempt = Boolean(params.exempt);
  // A sale at prices that include tax is stored net (storedNetSale): its net
  // subtotal is rounded once, so only a tax rounded once keeps
  // `subtotal − discount + tax = total`. Line by line, ten 1.00 lines at 5%
  // came to 9.52 + 0.50 with a 0.02 discount nobody gave. `line` applies when
  // the tax is added on top (and to purchases, which store each line's own).
  const rounding: TaxRoundingMode | undefined = inclusive ? "document" : params.rounding;
  const document: DocumentTaxResult = computeDocumentTax({
    side: "output",
    lines: params.items.map((item, index) => ({
      amount: lineAmounts[index]!,
      quantity: item.quantity || 0,
      group: item.group ?? null,
      ...(sharedDiscount ? { discount: sharedDiscount[index]! } : {}),
    })),
    discount: discountAmount,
    inclusive,
    exempt,
    rounding,
    currency,
  });

  // What the customer pays for the goods: tax-inclusive prices as marked.
  const taxable = Math.max(0, roundMoney(discountedSubtotal - discountAmount));
  const totalDiscount = roundMoney(lineDiscountTotal + discountAmount);
  const total = inclusive
    ? Math.max(0, roundMoney(taxable - (exempt ? document.workedTax : 0)))
    : Math.max(0, roundMoney(taxable + document.tax));

  return {
    subtotal,
    lineDiscountTotal,
    discountedSubtotal,
    tax: document.tax,
    discountAmount,
    totalDiscount,
    total,
    /** Each line's effective rate (fraction) and tax; the taxes add up to `tax`. */
    lineRates: document.lines.map((line) => line.rate),
    /** Each line's fixed tax (G4): its fixed rates per unit × the quantity; 0 without one. */
    lineFixed: document.lines.map((line) => line.fixed),
    lineTaxes: document.lines.map((line) => line.tax),
    /** Each line's share of the sale discount. */
    lineSaleDiscounts: document.lines.map((line) => line.discount),
    /** The tax inside tax-inclusive prices (0 when prices exclude it). */
    includedTax: inclusive ? document.workedTax : 0,
    inclusive,
    exempt,
    /** The whole worked document: per-line components, per-rate totals. */
    document,
  };
}

export type SaleTotals = ReturnType<typeof computeSaleTotals>;

/** One line as the sale stores it. */
export interface StoredSaleLine {
  /** Unit price — net of tax for a tax-inclusive sale. */
  price: number;
  /** A combo's part keeps its `source` and `extra` (net of tax too, for a tax-inclusive sale), an offer's line its `source` and offer. */
  lineDiscount?: {
    type: "percent" | "amount";
    value: number;
    amount: number;
    source?: "combo" | "promotion";
    extra?: number;
    promotionId?: string;
    label?: string;
  };
}

/** A combo part's marks on its stored discount, an offer's on its line's; nothing on any other line. */
function comboMarks(
  lineDiscount: SaleLineDiscount,
  extra: (value: number) => number,
): { source?: "combo" | "promotion"; extra?: number; promotionId?: string; label?: string } {
  if (lineDiscount.source === "promotion") {
    return { source: "promotion", ...(lineDiscount.promotionId ? { promotionId: lineDiscount.promotionId } : {}), ...(lineDiscount.label ? { label: lineDiscount.label } : {}) };
  }
  if (lineDiscount.source !== "combo") return {};
  const given = Math.max(0, Number(lineDiscount.extra) || 0);
  return { source: "combo", ...(given > 0 ? { extra: extra(given) } : {}) };
}

/**
 * How a sale is written.
 *
 * A tax-exclusive sale is written as rung up. A tax-inclusive one is written
 * NET of tax — each line's price and markdown without the tax inside them,
 * the tax on its own — so `subtotal − discount + tax = total` holds and every
 * reader built on it (returns, the journals, the reports) works unchanged.
 * The receipt the customer holds keeps the shelf prices; the sale records
 * that its prices included tax.
 */
export function storedNetSale(
  items: SaleItemInput[],
  totals: SaleTotals,
  currency?: string | null,
): { lines: StoredSaleLine[]; subtotal: number; discount: number } {
  const code = currency || "USD";
  const lineDiscountOf = (item: SaleItemInput) =>
    computeLineDiscountAmount(item.price || 0, item.quantity || 0, item.lineDiscount, code);
  if (!totals.inclusive) {
    return {
      lines: items.map((item) => ({
        price: item.price,
        ...(item.lineDiscount
          ? {
              lineDiscount: {
                type: item.lineDiscount.type,
                value: item.lineDiscount.value,
                amount: lineDiscountOf(item),
                ...comboMarks(item.lineDiscount, (given) => given),
              },
            }
          : {}),
      })),
      subtotal: totals.subtotal,
      discount: totals.totalDiscount,
    };
  }
  // A markdown comes off the price with its percent tax only; a unit price also carries the line's
  // fixed tax per unit (G4), which no markdown lowers.
  const net = (value: number, index: number) => value / (1 + totals.lineRates[index]!);
  const fixedPerUnit = (index: number) => {
    const quantity = items[index]!.quantity || 0;
    const fixed = totals.lineFixed?.[index] ?? 0;
    return quantity > 0 && fixed > 0 ? fixed / quantity : 0;
  };
  const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
  const lines = items.map((item, index) => {
    const amount = lineDiscountOf(item);
    return {
      price: round6(Math.max(0, net(item.price - fixedPerUnit(index), index))),
      ...(item.lineDiscount
        ? {
            lineDiscount: {
              type: item.lineDiscount.type,
              value:
                item.lineDiscount.type === "amount"
                  ? round6(net(item.lineDiscount.value, index))
                  : item.lineDiscount.value,
              amount: quantizeToCurrency(net(amount, index), code),
              ...comboMarks(item.lineDiscount, (given) => Math.min(quantizeToCurrency(net(amount, index), code), quantizeToCurrency(net(given, index), code))),
            },
          }
        : {}),
    };
  });
  const subtotal = quantizeToCurrency(
    lines.reduce((sum, line, index) => sum + line.price * (items[index]!.quantity || 0), 0),
    code,
  );
  // Whatever makes `subtotal − discount + tax` the total the customer paid.
  const discount = Math.max(0, quantizeToCurrency(subtotal + totals.tax - totals.total, code));
  return { lines, subtotal, discount };
}
