import { roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import { buildLineTaxSnapshot, computeDocumentTax, type LineTaxSnapshot, type TaxRateTotal } from "@/lib/tax/document-tax";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * What a purchase document comes to: each line at quantity × unit price, its
 * input tax through M1's one engine (`side: "input"`), with the document's
 * prices including tax or not. The order, the bill and their forms all read
 * these, so a preview and the stored document agree to the cent.
 *
 * Client-safe and pure.
 */

export interface PurchaseLineInput {
  quantity: number;
  /** Tax inside it when the document's prices include tax. */
  unitPrice: number;
  group: ResolvedTaxGroup | null;
}

export interface PurchaseLineAmounts {
  /** Net of tax: the goods' value. */
  taxable: number;
  taxAmount: number;
  total: number;
  /** taxable ÷ quantity, to six places: what one unit costs net of tax. */
  netUnitCost: number;
  tax: LineTaxSnapshot;
}

export interface PurchaseDocumentAmounts {
  lines: PurchaseLineAmounts[];
  subtotal: number;
  taxTotal: number;
  total: number;
  byRate: TaxRateTotal[];
}

export function purchaseDocumentAmounts(
  lines: readonly PurchaseLineInput[],
  options: { inclusive: boolean; rounding?: TaxRoundingMode; currency: string },
): PurchaseDocumentAmounts {
  const q = (value: number) => quantizeToCurrency(value, options.currency);
  const worked = computeDocumentTax({
    side: "input",
    lines: lines.map((line) => ({
      amount: q(Math.max(0, Number(line.unitPrice) || 0) * Math.max(0, roundQuantity(Number(line.quantity) || 0))),
      // G4: a fixed rate is charged on each unit.
      quantity: Math.max(0, roundQuantity(Number(line.quantity) || 0)),
      group: line.group,
    })),
    inclusive: options.inclusive,
    rounding: options.rounding,
    currency: options.currency,
  });
  const amounts = worked.lines.map((line, index): PurchaseLineAmounts => {
    const quantity = roundQuantity(Number(lines[index]!.quantity) || 0);
    const taxable = q(line.taxable);
    const taxAmount = q(line.tax);
    return {
      taxable,
      taxAmount,
      total: q(taxable + taxAmount),
      netUnitCost: quantity > 0 ? roundCost(taxable / quantity) : 0,
      tax: buildLineTaxSnapshot(line, worked.inclusive),
    };
  });
  const subtotal = q(amounts.reduce((sum, line) => sum + line.taxable, 0));
  const taxTotal = q(amounts.reduce((sum, line) => sum + line.taxAmount, 0));
  return { lines: amounts, subtotal, taxTotal, total: q(subtotal + taxTotal), byRate: worked.byRate };
}
