import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * How a customer's receipt is spread over their open dues, as plain
 * arithmetic (the receipt form previews with it, the service applies it):
 *
 * - every allocation is above zero and at most what the due still owes;
 * - several allocations to one due count together;
 * - the allocations add up to at most what is being allocated (the receipt,
 *   or what is left of its advance);
 * - what no due takes stays with the customer as an advance.
 *
 * A due is a credit sale's, or an opening due carried over from the old
 * system (G2, owner 2026-10-13); an allocation names one or the other.
 *
 * The same rules P1 keeps for a supplier's bills (lib/purchasing/
 * payment-allocation.ts), for sales. Client-safe.
 */

export type OpenDueKind = "sale" | "opening_due";

export interface OpenDue {
  /** The sale's or the opening due's id. */
  id: string;
  /** A sale's when absent. */
  kind?: OpenDueKind;
  customerId: string;
  due: number;
  /** When it was sold (an opening due: its day): oldest first is the default order. */
  soldAt: Date | string;
  number?: string;
}

/** One allocation: a sale (`saleId`) or an opening due (`openingDueId`). */
export interface DueAllocationInput {
  saleId?: string | null;
  openingDueId?: string | null;
  amount: number;
}

export interface DueAllocationPlan {
  allocations: DueAllocationInput[];
  allocated: number;
  unallocated: number;
}

export class ReceiptRuleError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "ReceiptRuleError";
  }
}

/** The due an allocation names. */
export const allocationTarget = (row: Pick<DueAllocationInput, "saleId" | "openingDueId">): string => String(row.openingDueId || row.saleId || "");

/** The allocation that pays this due, shaped by its kind. */
export function allocationFor(due: Pick<OpenDue, "id" | "kind">, amount: number): DueAllocationInput {
  return due.kind === "opening_due" ? { openingDueId: due.id, amount } : { saleId: due.id, amount };
}

const what = (due: Pick<OpenDue, "kind">) => (due.kind === "opening_due" ? "opening due" : "sale");

/** Checks requested allocations against the customer's open dues; zero allocations are dropped. */
export function planDueAllocations(params: {
  available: number;
  customerId: string;
  dues: readonly OpenDue[];
  allocations: readonly DueAllocationInput[];
  currency: string;
}): DueAllocationPlan {
  const q = (value: number) => quantizeToCurrency(value, params.currency);
  const available = q(params.available);
  if (!(available > 0)) throw new ReceiptRuleError("There is nothing left to allocate", "amount");
  const dues = new Map(params.dues.map((due) => [due.id, due]));
  const byDue = new Map<string, number>();
  params.allocations.forEach((row, index) => {
    const amount = q(Number(row.amount) || 0);
    const field = row.openingDueId ? `allocations.${index}.openingDueId` : `allocations.${index}.saleId`;
    if (amount < 0) throw new ReceiptRuleError("An allocation cannot be negative", `allocations.${index}.amount`);
    if (amount === 0) return;
    const target = allocationTarget(row);
    const due = dues.get(target);
    if (!due || (row.openingDueId ? due.kind !== "opening_due" : due.kind === "opening_due")) {
      throw new ReceiptRuleError(row.openingDueId ? "This opening due is not open" : "This sale has no due open to pay", field);
    }
    if (due.customerId !== params.customerId) throw new ReceiptRuleError(`This ${what(due)} is another customer's`, field);
    const total = q((byDue.get(target) ?? 0) + amount);
    if (total > q(due.due)) {
      throw new ReceiptRuleError(`This ${what(due)} owes ${q(due.due)}: allocate at most that`, `allocations.${index}.amount`);
    }
    byDue.set(target, total);
  });
  const allocations = [...byDue.entries()].map(([id, amount]) => allocationFor(dues.get(id)!, amount));
  const allocated = q(allocations.reduce((sum, row) => sum + row.amount, 0));
  if (allocated > available) {
    throw new ReceiptRuleError(`The allocations come to ${allocated}, more than the ${available} there is to allocate`, "allocations");
  }
  return { allocations, allocated, unallocated: q(available - allocated) };
}

/** Oldest first (an opening due before a sale of the same moment), then lowest number: the order an automatic allocation pays in. */
export function compareDuesForPayment(a: OpenDue, b: OpenDue): number {
  const sold = new Date(a.soldAt).getTime() - new Date(b.soldAt).getTime();
  if (sold !== 0) return sold;
  const opening = Number(b.kind === "opening_due") - Number(a.kind === "opening_due");
  if (opening !== 0) return opening;
  return String(a.number ?? a.id).localeCompare(String(b.number ?? b.id));
}

/** Spreads an amount over open dues, oldest first; what does not fit is left as an advance. */
export function autoAllocateDues(params: { available: number; dues: readonly OpenDue[]; currency: string }): DueAllocationPlan {
  const q = (value: number) => quantizeToCurrency(value, params.currency);
  let left = q(params.available);
  const allocations: DueAllocationInput[] = [];
  for (const due of [...params.dues].sort(compareDuesForPayment)) {
    if (left <= 0) break;
    const amount = q(Math.min(left, q(due.due)));
    if (amount <= 0) continue;
    allocations.push(allocationFor(due, amount));
    left = q(left - amount);
  }
  const allocated = q(allocations.reduce((sum, row) => sum + row.amount, 0));
  return { allocations, allocated, unallocated: q(q(params.available) - allocated) };
}
