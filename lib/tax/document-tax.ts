import { quantizeToCurrency } from "@/lib/intl/money";
import type { TaxRoundingMode, TaxSide, TaxTreatment } from "@/lib/tax/tax-constants";
import { computeTax } from "@/lib/tax/tax-engine";
import {
  componentAmounts,
  componentTaxableAmounts,
  effectiveRate,
  fixedPerUnit,
  fractionToPercent,
  isFixedComponent,
  splitTaxByComponent,
  type ResolvedTaxGroup,
} from "@/lib/tax/tax-groups";

/**
 * The tax of a whole document — a sale (output tax) or a purchase (input
 * tax) — through the one engine (lib/tax/tax-engine.ts): each line at its
 * group's effective rate (plus its fixed rates per unit, G4), the document
 * discount shared first, prices with or without tax inside, the result split
 * back over each group's rates for the per-rate breakdown a tax return reads.
 *
 * Exempt (a tax-exempt sale or customer): nothing is charged; with
 * tax-inclusive prices the tax inside them comes off what the customer pays
 * (`workedTax` is what came off), exactly main-app's rule.
 *
 * Client-safe and pure. The snapshot (`buildLineTaxSnapshot`) is what a sale
 * or purchase line stores, so editing a rate never changes an old document.
 */

export interface DocumentTaxLineInput {
  /**
   * What the line sells (or buys) for before the document discount and after
   * its own line discount: tax-inclusive when the document's prices are.
   */
  amount: number;
  /** The units on the line: what a fixed rate (G4) is charged on. Absent: 1. */
  quantity?: number;
  /** The line's group; null for tax-free. */
  group: ResolvedTaxGroup | null;
  /** This line's own share of the document discount, when known. */
  discount?: number;
}

export interface DocumentTaxInput {
  side: TaxSide;
  lines: DocumentTaxLineInput[];
  /** The document-wide discount. */
  discount?: number;
  inclusive?: boolean;
  exempt?: boolean;
  rounding?: TaxRoundingMode;
  currency: string;
}

export interface LineComponentTax {
  rateId: string;
  name: string;
  code?: string;
  /** Percent, as charged (0 for a fixed rate). */
  rate: number;
  compound: boolean;
  /** A fixed rate (G4): the amount charged per unit. */
  fixed?: number;
  /** What this rate was charged on. */
  taxable: number;
  tax: number;
}

export interface DocumentTaxLineResult {
  groupId: string | null;
  groupName?: string;
  /** How the group's sales are reported (G8); absent for a line with no group. */
  treatment?: TaxTreatment;
  /** The group's effective rate on the price, a fraction. */
  rate: number;
  /** The group's fixed tax on this line (G4): per unit × the quantity; 0 without a fixed rate. */
  fixed: number;
  /** This line's share of the document discount. */
  discount: number;
  /** The line net of tax and of every discount — the goods' value. */
  taxable: number;
  /** Tax charged on this line (0 when exempt). */
  tax: number;
  /** The tax the line would carry if not exempt (inside the price when inclusive). */
  workedTax: number;
  components: LineComponentTax[];
}

export interface TaxRateTotal {
  rateId: string;
  name: string;
  code?: string;
  rate: number;
  compound: boolean;
  fixed?: number;
  taxable: number;
  tax: number;
}

export interface DocumentTaxResult {
  side: TaxSide;
  inclusive: boolean;
  exempt: boolean;
  /** Tax charged on the document. */
  tax: number;
  /** What the tax would be if not exempt; for inclusive prices, the tax inside them. */
  workedTax: number;
  /** Σ line `taxable`: the goods net of tax and discounts. */
  taxable: number;
  lines: DocumentTaxLineResult[];
  /** Charged tax per rate, for the tax report and the receipt's breakdown. */
  byRate: TaxRateTotal[];
}

const quantityOf = (line: Pick<DocumentTaxLineInput, "quantity">) => {
  const quantity = Number(line.quantity ?? 1);
  return Number.isFinite(quantity) ? Math.max(0, quantity) : 0;
};

export function computeDocumentTax(input: DocumentTaxInput): DocumentTaxResult {
  const currency = input.currency || "USD";
  const q = (value: number) => quantizeToCurrency(value, currency);
  const inclusive = Boolean(input.inclusive);
  const exempt = Boolean(input.exempt);
  const rates = input.lines.map((line) => effectiveRate(line.group));
  const fixeds = input.lines.map((line) => fixedPerUnit(line.group) * quantityOf(line));

  const worked = computeTax({
    lines: input.lines.map((line, index) => ({
      amount: line.amount,
      rate: rates[index]!,
      ...(fixeds[index]! > 0 ? { fixed: fixeds[index]! } : {}),
      ...(typeof line.discount === "number" ? { discount: line.discount } : {}),
    })),
    discount: input.discount,
    inclusive,
    currency,
    rounding: input.rounding,
  });

  const byRate = new Map<string, TaxRateTotal>();
  const lines = input.lines.map((line, index): DocumentTaxLineResult => {
    const amount = q(Math.max(0, Number(line.amount) || 0));
    const quantity = quantityOf(line);
    const discount = worked.lineDiscounts[index] ?? 0;
    const workedTax = worked.lineTaxes[index] ?? 0;
    const afterDiscount = Math.max(0, q(amount - discount));
    const taxable = inclusive ? Math.max(0, q(afterDiscount - workedTax)) : afterDiscount;
    const tax = exempt ? 0 : workedTax;
    const shares = splitTaxByComponent(tax, line.group, currency, componentAmounts(taxable, quantity, line.group));
    const taxableByComponent = componentTaxableAmounts(taxable, line.group, currency, quantity);
    const components = (line.group?.components ?? []).map((component, position): LineComponentTax => ({
      rateId: component.rateId,
      name: component.name,
      ...(component.code ? { code: component.code } : {}),
      rate: isFixedComponent(component) ? 0 : fractionToPercent(component.rate),
      compound: component.compound,
      ...(isFixedComponent(component) ? { fixed: Math.max(0, Number(component.fixed) || 0) } : {}),
      taxable: taxableByComponent[position] ?? 0,
      tax: shares[position] ?? 0,
    }));
    for (const component of components) {
      const total = byRate.get(component.rateId);
      if (total) {
        total.taxable = q(total.taxable + component.taxable);
        total.tax = q(total.tax + component.tax);
      } else {
        byRate.set(component.rateId, { ...component });
      }
    }
    return {
      groupId: line.group?.id ?? null,
      ...(line.group ? { groupName: line.group.name } : {}),
      ...(line.group?.treatment ? { treatment: line.group.treatment } : {}),
      rate: rates[index]!,
      fixed: fixeds[index]!,
      discount,
      taxable,
      tax,
      workedTax,
      components,
    };
  });

  return {
    side: input.side,
    inclusive,
    exempt,
    tax: exempt ? 0 : worked.tax,
    workedTax: worked.tax,
    taxable: q(lines.reduce((sum, line) => sum + line.taxable, 0)),
    lines,
    byRate: [...byRate.values()],
  };
}

/**
 * One line's tax on its own — PLAN §4.1's `computeLineTax`, for a purchase
 * line or a preview: quantity × unit price, less the line's discount.
 */
export function computeLineTax(params: {
  unitPrice: number;
  quantity: number;
  group: ResolvedTaxGroup | null;
  pricesIncludeTax?: boolean;
  /** Money off this line. */
  discount?: number;
  side?: TaxSide;
  rounding?: TaxRoundingMode;
  currency: string;
}): DocumentTaxLineResult {
  const quantity = Math.max(0, Number(params.quantity) || 0);
  const gross = Math.max(0, Number(params.unitPrice) || 0) * quantity;
  const result = computeDocumentTax({
    side: params.side ?? "output",
    lines: [{ amount: Math.max(0, gross - Math.max(0, Number(params.discount) || 0)), quantity, group: params.group }],
    inclusive: params.pricesIncludeTax,
    rounding: params.rounding,
    currency: params.currency,
  });
  return result.lines[0]!;
}

/** What a sale or purchase line stores about its tax. */
export interface LineTaxSnapshot {
  groupId: string | null;
  groupName?: string;
  /** How the group's sales are reported (G8). */
  treatment?: TaxTreatment;
  /** The group's effective rate on the price, percent. */
  rate: number;
  inclusive: boolean;
  taxable: number;
  tax: number;
  components: LineComponentTax[];
}

export function buildLineTaxSnapshot(line: DocumentTaxLineResult, inclusive: boolean): LineTaxSnapshot {
  return {
    groupId: line.groupId,
    ...(line.groupName ? { groupName: line.groupName } : {}),
    ...(line.treatment ? { treatment: line.treatment } : {}),
    rate: fractionToPercent(line.rate),
    inclusive,
    taxable: line.taxable,
    tax: line.tax,
    components: line.components.map((component) => ({ ...component })),
  };
}
