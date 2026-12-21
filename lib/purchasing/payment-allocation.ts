import { quantizeToCurrency } from "@/lib/intl/money";
import { PurchaseRuleError } from "./purchase-rule-error";

/**
 * How a supplier payment is spread over the supplier's open bills, as plain
 * arithmetic — the payment screen previews with it, the service (and G2's
 * allocation screen later) applies it:
 *
 * - every allocation is above zero and at most what the bill still owes;
 * - the allocations add up to at most what is being allocated (the payment,
 *   or its unallocated rest);
 * - what is not allocated stays with the supplier as an advance (the owner's
 *   decision), to be allocated to a later bill.
 *
 * G2: an opening due (a payable carried over from the old system, owner
 * 2026-10-13) is paid the same way; an allocation names a bill or one.
 *
 * Amounts are in the business's currency, quantized to it. Client-safe.
 */

export interface OpenBill {
  id: string;
  /** G2: a bill's when absent. */
  kind?: "bill" | "opening_due";
  supplierId: string;
  dueAmount: number;
  /** Oldest due first is the default order. */
  dueDate: Date | string;
  billDate?: Date | string;
  number?: string;
}

/** One allocation: a bill (`billId`) or, G2, an opening due (`openingDueId`). */
export interface AllocationInput {
  billId?: string | null;
  openingDueId?: string | null;
  amount: number;
}

/** The bill or opening due an allocation names. */
export const allocationTarget = (row: Pick<AllocationInput, "billId" | "openingDueId">): string => String(row.openingDueId || row.billId || "");

/** The allocation that pays this bill or opening due, shaped by its kind. */
export function allocationFor(bill: Pick<OpenBill, "id" | "kind">, amount: number): AllocationInput {
  return bill.kind === "opening_due" ? { openingDueId: bill.id, amount } : { billId: bill.id, amount };
}

const what = (bill: Pick<OpenBill, "kind">) => (bill.kind === "opening_due" ? "opening due" : "bill");

export interface AllocationPlan {
  allocations: AllocationInput[];
  allocated: number;
  unallocated: number;
}

/**
 * Checks requested allocations: bills of this supplier, open, each paid at
 * most its due; several allocations to one bill count together. Zero
 * allocations are dropped.
 */
export function planAllocations(params: {
  /** What may be allocated: a new payment's amount, or an old one's unallocated rest. */
  available: number;
  supplierId: string;
  bills: readonly OpenBill[];
  allocations: readonly AllocationInput[];
  currency: string;
}): AllocationPlan {
  const q = (value: number) => quantizeToCurrency(value, params.currency);
  const available = q(params.available);
  if (!(available > 0)) throw new PurchaseRuleError("There is nothing left to allocate", "amount");
  const bills = new Map(params.bills.map((bill) => [bill.id, bill]));
  const byBill = new Map<string, number>();
  params.allocations.forEach((row, index) => {
    const amount = q(Number(row.amount) || 0);
    if (amount < 0) throw new PurchaseRuleError("An allocation cannot be negative", `allocations.${index}.amount`);
    if (amount === 0) return;
    const field = row.openingDueId ? `allocations.${index}.openingDueId` : `allocations.${index}.billId`;
    const target = allocationTarget(row);
    const bill = bills.get(target);
    if (!bill || (row.openingDueId ? bill.kind !== "opening_due" : bill.kind === "opening_due")) {
      throw new PurchaseRuleError(row.openingDueId ? "This opening due is not open" : "This bill is not open", field);
    }
    if (bill.supplierId !== params.supplierId) throw new PurchaseRuleError(`This ${what(bill)} is another supplier's`, field);
    const total = q((byBill.get(target) ?? 0) + amount);
    if (total > q(bill.dueAmount)) {
      throw new PurchaseRuleError(`This ${what(bill)} owes ${q(bill.dueAmount)}: allocate at most that`, `allocations.${index}.amount`);
    }
    byBill.set(target, total);
  });
  const allocations = [...byBill.entries()].map(([id, amount]) => allocationFor(bills.get(id)!, amount));
  const allocated = q(allocations.reduce((sum, row) => sum + row.amount, 0));
  if (allocated > available) {
    throw new PurchaseRuleError(`The allocations come to ${allocated}, more than the ${available} there is to allocate`, "allocations");
  }
  return { allocations, allocated, unallocated: q(available - allocated) };
}

/** Oldest due first, then oldest bill, then lowest number: the order an automatic allocation pays in. */
export function compareBillsForPayment(a: OpenBill, b: OpenBill): number {
  const due = new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
  if (due !== 0) return due;
  const dated = new Date(a.billDate ?? 0).getTime() - new Date(b.billDate ?? 0).getTime();
  if (dated !== 0) return dated;
  return String(a.number ?? a.id).localeCompare(String(b.number ?? b.id));
}

/** Spreads an amount over open bills, oldest due first; what does not fit is left unallocated. */
export function autoAllocate(params: { available: number; bills: readonly OpenBill[]; currency: string }): AllocationPlan {
  const q = (value: number) => quantizeToCurrency(value, params.currency);
  let left = q(params.available);
  const allocations: AllocationInput[] = [];
  for (const bill of [...params.bills].sort(compareBillsForPayment)) {
    if (left <= 0) break;
    const amount = q(Math.min(left, q(bill.dueAmount)));
    if (amount <= 0) continue;
    allocations.push(allocationFor(bill, amount));
    left = q(left - amount);
  }
  const allocated = q(allocations.reduce((sum, row) => sum + row.amount, 0));
  return { allocations, allocated, unallocated: q(q(params.available) - allocated) };
}
