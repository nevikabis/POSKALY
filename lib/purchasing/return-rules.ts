import { roundQuantity } from "@/lib/inventory/stock-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import { billableQuantity, type ReceiptLineProgress } from "./bill-rules";
import { PurchaseRuleError } from "./purchase-rule-error";

/**
 * Goods going back to the supplier (the debit note), as plain rules:
 *
 * - A receipt line can send back what arrived less what already went back
 *   (`returnableQuantity`); the stock ledger also refuses units the branch no
 *   longer holds.
 * - Units not billed yet go back first (`fromUnbilled`): they come off what
 *   can still be billed, at the receipt's cost (goods received not billed).
 *   Only the rest (`fromBilled`) was owed on a bill: it is credited at the
 *   billed price with its tax, latest bill first, and taken off those bills'
 *   dues; what a paid bill cannot take stays with the supplier as credit.
 *
 * Client-safe.
 */

/** Units of a receipt line that can still go back. */
export function returnableQuantity(line: ReceiptLineProgress): number {
  return Math.max(0, roundQuantity((Number(line.quantity) || 0) - (Number(line.returnedQuantity) || 0)));
}

/** Splits a return of `quantity` units into the unbilled and the billed part. */
export function splitReturnQuantity(
  line: ReceiptLineProgress,
  quantity: number,
  field = "quantity",
): { fromUnbilled: number; fromBilled: number } {
  const units = roundQuantity(Number(quantity) || 0);
  if (!(units > 0)) throw new PurchaseRuleError("Send back at least some units", field);
  const room = returnableQuantity(line);
  if (units > room) {
    throw new PurchaseRuleError(room === 0 ? "Everything on this receipt line went back already" : `Only ${room} of this receipt line can go back`, field);
  }
  const fromUnbilled = Math.min(units, billableQuantity(line));
  return { fromUnbilled, fromBilled: roundQuantity(units - fromUnbilled) };
}

/** A bill line that billed a receipt line, with what returns have credited against it so far. */
export interface CreditableBillLine {
  billId: string;
  billNumber: string;
  billLineId: string;
  billDate: Date | string;
  quantity: number;
  taxable: number;
  taxAmount: number;
  creditedQuantity?: number;
  creditedTaxable?: number;
  creditedTax?: number;
  /** G17: the bill is reverse charge: its tax was never owed to the supplier. */
  reverseCharge?: boolean;
}

export interface BilledCreditPart {
  billId: string;
  billNumber: string;
  billLineId: string;
  quantity: number;
  /** The bill line's net price per unit. */
  unitTaxable: number;
  taxable: number;
  tax: number;
  /** What the supplier credits: the price with its tax, or (G17, reverse charge) the price alone. */
  total: number;
  /** G17: credited against a reverse-charge bill. */
  reverseCharge?: boolean;
}

/** Units of a bill line not credited by a return yet. */
export function creditableQuantity(line: Pick<CreditableBillLine, "quantity" | "creditedQuantity">): number {
  return Math.max(0, roundQuantity((Number(line.quantity) || 0) - (Number(line.creditedQuantity) || 0)));
}

/**
 * Credits `quantity` billed units against the bill lines that billed them,
 * latest bill first, at each line's own price and tax. The last units of a
 * line take exactly what is left of its amounts, so crediting a whole line
 * gives back its whole amount, to the cent.
 */
export function creditBilledUnits(lines: readonly CreditableBillLine[], quantity: number, currency: string): BilledCreditPart[] {
  const q = (value: number) => quantizeToCurrency(value, currency);
  let left = roundQuantity(Number(quantity) || 0);
  if (left === 0) return [];
  const ordered = [...lines].sort(
    (a, b) => new Date(b.billDate).getTime() - new Date(a.billDate).getTime() || b.billNumber.localeCompare(a.billNumber),
  );
  const parts: BilledCreditPart[] = [];
  for (const line of ordered) {
    if (left <= 0) break;
    const room = creditableQuantity(line);
    if (room <= 0) continue;
    const take = Math.min(left, room);
    const lineQuantity = Number(line.quantity) || 0;
    const restTaxable = q((Number(line.taxable) || 0) - (Number(line.creditedTaxable) || 0));
    const restTax = q((Number(line.taxAmount) || 0) - (Number(line.creditedTax) || 0));
    const whole = take === room;
    const taxable = whole ? restTaxable : Math.min(restTaxable, q(((Number(line.taxable) || 0) * take) / lineQuantity));
    const tax = whole ? restTax : Math.min(restTax, q(((Number(line.taxAmount) || 0) * take) / lineQuantity));
    parts.push({
      billId: line.billId,
      billNumber: line.billNumber,
      billLineId: line.billLineId,
      quantity: take,
      unitTaxable: lineQuantity > 0 ? q((Number(line.taxable) || 0) / lineQuantity) : 0,
      taxable,
      tax,
      // G17: a reverse-charge bill owed the supplier its price only.
      total: line.reverseCharge ? taxable : q(taxable + tax),
      ...(line.reverseCharge ? { reverseCharge: true } : {}),
    });
    left = roundQuantity(left - take);
  }
  if (left > 0) throw new PurchaseRuleError("The bills for these units could not be found; reload and try again", "lines");
  return parts;
}

/**
 * Takes each bill's credit off its due; a bill that is already paid keeps
 * nothing, and what it could not take stays with the supplier as credit.
 */
export function applyCreditsToBills(
  credits: readonly { billId: string; amount: number }[],
  bills: ReadonlyMap<string, { dueAmount: number }>,
  currency: string,
): { applied: Array<{ billId: string; amount: number }>; unapplied: number } {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const byBill = new Map<string, number>();
  for (const credit of credits) byBill.set(credit.billId, q((byBill.get(credit.billId) ?? 0) + credit.amount));
  const applied: Array<{ billId: string; amount: number }> = [];
  let unapplied = 0;
  for (const [billId, amount] of byBill) {
    const due = q(bills.get(billId)?.dueAmount ?? 0);
    const take = q(Math.max(0, Math.min(amount, due)));
    if (take > 0) applied.push({ billId, amount: take });
    unapplied = q(unapplied + amount - take);
  }
  return { applied, unapplied };
}
