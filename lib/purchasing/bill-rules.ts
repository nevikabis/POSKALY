import { businessDay } from "../dates/business-time";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import { PurchaseRuleError } from "./purchase-rule-error";
import type { GoodsReceiptBillingStatus, SupplierBillStatus } from "./purchase-statuses";

/**
 * Bills against goods receipts, as plain rules:
 *
 * - A receipt line can be billed for what arrived less what went back less
 *   what is billed already (`billableQuantity`). A bill never bills more than
 *   arrived; a direct bill has charge lines only and no receipt behind them.
 * - The bill's price is what is owed (the owner's decision); beside it each
 *   goods line keeps the receipt's net cost, and the difference is the price
 *   variance accounting posts. Stock keeps the cost it came in at.
 * - What is left to pay is total − paid − credited (debit notes); the status
 *   follows from it.
 * - A bill recorded by mistake is voided while nothing paid or credited it
 *   (`billVoidRefusal`); its goods can then be billed again.
 *
 * Client-safe.
 */

export interface ReceiptLineProgress {
  quantity: number;
  billedQuantity?: number;
  returnedQuantity?: number;
}

/** Units of a receipt line that may still be billed. */
export function billableQuantity(line: ReceiptLineProgress): number {
  return Math.max(
    0,
    roundQuantity((Number(line.quantity) || 0) - (Number(line.billedQuantity) || 0) - (Number(line.returnedQuantity) || 0)),
  );
}

/**
 * How much of a receipt is billed: `billed` once nothing is left to bill
 * (every unit billed, or sent back), `partially_billed` once some is,
 * `unbilled` before.
 */
export function receiptBillingStatus(lines: readonly ReceiptLineProgress[]): GoodsReceiptBillingStatus {
  if (lines.every((line) => billableQuantity(line) === 0)) return "billed";
  return lines.some((line) => (Number(line.billedQuantity) || 0) > 0) ? "partially_billed" : "unbilled";
}

/**
 * Why a goods receipt cannot be reversed now, or null when it can. A reversal
 * undoes a receipt entered by mistake, so only while nothing hangs on it: no
 * unit of it billed (void the bill first) and none sent back (that return
 * stays, and the rest goes back by another return). The stock ledger also
 * refuses units the branch no longer holds.
 */
export function receiptReversalRefusal(receipt: { status?: string | null; lines: readonly ReceiptLineProgress[] }): string | null {
  if (receipt.status === "reversed") return "This goods receipt is reversed already";
  if (receipt.lines.some((line) => (Number(line.billedQuantity) || 0) > 0)) return "Goods on this receipt are billed: void the bill first";
  if (receipt.lines.some((line) => (Number(line.returnedQuantity) || 0) > 0)) {
    return "Goods on this receipt went back to the supplier: return the rest instead";
  }
  return null;
}

export interface BillableReceiptLine extends ReceiptLineProgress {
  id: string;
  /** The receipt the line is on: a bill draws from one supplier at one branch. */
  supplierId: string;
  locationId: string;
  /** The receipt was reversed: nothing on it arrived, nothing can be billed. */
  reversed?: boolean;
}

export interface BillGoodsInput {
  goodsReceiptLineId: string;
  quantity: number;
  /** The line's position on the bill, when the goods lines are a filtered list (for the error's field). */
  index?: number;
}

/**
 * Checks a bill's goods lines against the receipts they bill: every line names
 * a receipt line of this supplier at this branch, and no receipt line is
 * billed past what it may still be (lines naming the same receipt line count
 * together). Returns the quantity each receipt line takes.
 */
export function planBillGoods(
  receiptLines: readonly BillableReceiptLine[],
  input: readonly BillGoodsInput[],
  context: { supplierId: string; locationId: string; fieldPrefix?: string },
): Map<string, number> {
  const prefix = context.fieldPrefix ?? "lines";
  const known = new Map(receiptLines.map((line) => [line.id, line]));
  const taken = new Map<string, number>();
  input.forEach((row, position) => {
    const index = row.index ?? position;
    const line = known.get(row.goodsReceiptLineId);
    if (!line) throw new PurchaseRuleError("This line is not on a goods receipt", `${prefix}.${index}.goodsReceiptLineId`);
    if (line.reversed) throw new PurchaseRuleError("This goods receipt was reversed: nothing on it can be billed", `${prefix}.${index}.goodsReceiptLineId`);
    if (line.supplierId !== context.supplierId) {
      throw new PurchaseRuleError("This goods receipt is from another supplier", `${prefix}.${index}.goodsReceiptLineId`);
    }
    if (line.locationId !== context.locationId) {
      throw new PurchaseRuleError("This goods receipt is at another branch: bill each branch on its own", `${prefix}.${index}.goodsReceiptLineId`);
    }
    const quantity = roundQuantity(Number(row.quantity) || 0);
    if (!(quantity > 0)) throw new PurchaseRuleError("Bill at least some units", `${prefix}.${index}.quantity`);
    const total = roundQuantity((taken.get(line.id) ?? 0) + quantity);
    const room = billableQuantity(line);
    if (total > room) {
      throw new PurchaseRuleError(
        room === 0 ? "Everything on this receipt line is billed or returned" : `Only ${room} of this receipt line can still be billed`,
        `${prefix}.${index}.quantity`,
      );
    }
    taken.set(line.id, total);
  });
  return taken;
}

/** The price variance of a goods line, net of tax: what the bill says less what stock took in. */
export function billLineVariance(line: { taxable: number; quantity: number; receivedUnitCost: number }, currency: string): number {
  return quantizeToCurrency(
    (Number(line.taxable) || 0) - roundQuantity(Number(line.quantity) || 0) * (Number(line.receivedUnitCost) || 0),
    currency,
  );
}

/** What is left to pay on a bill, and its status. */
export function billPaymentState(
  bill: { total: number; paidAmount?: number; creditedAmount?: number },
  currency: string,
): { dueAmount: number; status: SupplierBillStatus } {
  const total = quantizeToCurrency(Number(bill.total) || 0, currency);
  const settled = quantizeToCurrency((Number(bill.paidAmount) || 0) + (Number(bill.creditedAmount) || 0), currency);
  const dueAmount = Math.max(0, quantizeToCurrency(total - settled, currency));
  const status: SupplierBillStatus = dueAmount === 0 ? "paid" : settled > 0 ? "partially_paid" : "unpaid";
  return { dueAmount, status };
}

/**
 * Why a bill cannot be voided now, or null when it can. A void undoes a bill
 * recorded by mistake, so only while nothing hangs on it: no payment on it
 * (a reversed one no longer counts) and no purchase return's credit, applied
 * or not (the return's billed part names the bill). The service and the
 * detail screen's button ask the same question.
 */
export function billVoidRefusal(bill: {
  status: SupplierBillStatus;
  paidAmount?: number;
  creditedAmount?: number;
  lines: ReadonlyArray<{ creditedQuantity?: number }>;
}): string | null {
  if (bill.status === "void") return "This bill is void already";
  if ((Number(bill.paidAmount) || 0) > 0) return "Payments are on this bill: reverse them first";
  if ((Number(bill.creditedAmount) || 0) > 0 || bill.lines.some((line) => (Number(line.creditedQuantity) || 0) > 0)) {
    return "A purchase return credited this bill: it cannot be voided";
  }
  return null;
}

/** A bill falls due its supplier's payment terms after its date (M3: `paymentTermsDays`). */
export function billDueDate(billDate: Date, paymentTermsDays: number | null | undefined): Date {
  const days = Number.isInteger(paymentTermsDays) && (paymentTermsDays as number) > 0 ? (paymentTermsDays as number) : 0;
  return new Date(billDate.getTime() + days * 86_400_000);
}

/** Overdue: something is still owed and its due date has passed (a void bill owes nothing). */
export function isBillOverdue(bill: { dueAmount: number; dueDate: Date | string; status?: SupplierBillStatus }, now: Date, timeZone = "UTC"): boolean {
  return bill.status !== "void" && bill.dueAmount > 0 && new Date(bill.dueDate).toISOString().slice(0, 10) < businessDay(now, timeZone);
}

/** A supplier's invoice number folded for the one-bill-per-number check: case and runs of spaces do not count. */
export function supplierReferenceKey(reference: string | null | undefined): string | undefined {
  const folded = (reference ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return folded ? folded : undefined;
}
