import type { HotelFolioEntry, HotelFolioLineKind } from "@/lib/pg/schema";
import { round4 } from "../hotel-access";

/**
 * BT H2 Hotel (D-784): a folio's sums and its settlement, pure (no database).
 *
 * A folio's lines are append-only: a `charge` (or a `transfer_in`, a line moved in from another folio) stays open until a
 * `reversal` or a `transfer_out` names it. The open lines are the folio:
 *
 *   billed     open lines a sale has billed: a sale charged to the room (`room_charge`, its own sale) and, once the folio is
 *              billed, its final sale's total (tax included) in place of the lines it billed;
 *   unbilled   open lines no sale has billed yet (room nights at their posted amounts, extras, early/late, damages, adjustments):
 *              the final sale bills them as its lines;
 *   paid       the folio's payments less its refunds; the deposits taken on it, less what was refunded of them, count as paid
 *              (the guest ledger holds them both: hotel-money-postings.ts);
 *   balance    billed + unbilled − paid − deposits: what the guest still owes (below 0: what is owed back).
 *
 * A settlement takes payments that come to the balance exactly, or, when the deposits are more than the folio, refunds the
 * rest of them (newest deposit first); a folio is closed at 0.
 */

export interface FolioLineLike {
  _id: string;
  entry: HotelFolioEntry;
  kind: HotelFolioLineKind;
  amount: number;
  ofLineId: string | null;
  billedSaleId: string | null;
}

/** The lines still on the folio: charges and lines moved in that no reversal or move-out names. */
export function openLines<T extends FolioLineLike>(lines: readonly T[]): T[] {
  // BT H6 (D-790): a split takes the line off whole (`split_out`) and puts its parts on (`split_in`: the part moved, on the
  // other folio, and the part kept, here).
  const closed = new Set(lines.filter((line) => line.entry === "reversal" || line.entry === "transfer_out" || line.entry === "split_out").map((line) => line.ofLineId).filter((id): id is string => Boolean(id)));
  return lines.filter((line) => (line.entry === "charge" || line.entry === "transfer_in" || line.entry === "split_in") && !closed.has(line._id));
}

/** BT H6 (D-790): the two parts of a line split off `amount` (pure): the part moved and the part kept, or why it cannot be. */
export function splitParts(lineAmount: number, amount: number): { moved: number; kept: number } | { problem: string } {
  const moved = round4(amount);
  if (!(moved > 0)) return { problem: "An amount above 0" };
  if (moved >= round4(lineAmount)) return { problem: `Less than the line's ${round4(lineAmount)}: move the whole line instead` };
  return { moved, kept: round4(lineAmount - moved) };
}

export interface FolioMoney {
  /** The final sale, once the folio is billed. */
  finalSaleId: string | null;
  /** Its total, tax included. */
  finalTotal: number | null;
  /** Folio payments taken (the tender's amounts). */
  payments: number;
  /** Folio refunds given. */
  refunds: number;
  /** Each deposit on the folio: its amount and what was refunded of it. */
  deposits: ReadonlyArray<{ amount: number; refunded: number }>;
}

export interface FolioTotals {
  billed: number;
  unbilled: number;
  /** billed + unbilled: the folio's charges (an estimate of the tax until billed). */
  charges: number;
  paid: number;
  deposits: number;
  balance: number;
  /** Open lines, by kind (the sums of their amounts). */
  byKind: Partial<Record<HotelFolioLineKind, number>>;
}

export function folioTotals(lines: readonly FolioLineLike[], money: FolioMoney): FolioTotals {
  const open = openLines(lines);
  let billed = 0;
  let unbilled = 0;
  const byKind: Partial<Record<HotelFolioLineKind, number>> = {};
  for (const line of open) {
    byKind[line.kind] = round4((byKind[line.kind] ?? 0) + line.amount);
    if (line.billedSaleId === null) unbilled += line.amount;
    else if (line.billedSaleId !== money.finalSaleId) billed += line.amount;
  }
  if (money.finalSaleId) billed += money.finalTotal ?? 0;
  const paid = round4(money.payments - money.refunds);
  const deposits = round4(money.deposits.reduce((sum, deposit) => sum + Math.max(0, deposit.amount - deposit.refunded), 0));
  billed = round4(billed);
  unbilled = round4(unbilled);
  const charges = round4(billed + unbilled);
  return { billed, unbilled, charges, paid, deposits, balance: round4(charges - paid - deposits), byKind };
}

export interface SettlementPayment {
  method: string;
  amount: number;
  reference?: string | null;
}

export type SettlementPlan =
  | { kind: "even" }
  | { kind: "pay"; amount: number }
  | { kind: "refund"; amount: number };

/** What settling a folio with this balance takes, or why the payments do not settle it (pure). */
export function settlementPlan(balance: number, payments: readonly SettlementPayment[]): { plan: SettlementPlan } | { problem: string } {
  const paying = round4(payments.reduce((sum, payment) => sum + payment.amount, 0));
  if (payments.some((payment) => !(payment.amount > 0))) return { problem: "Each payment is more than 0" };
  if (Math.abs(balance) < 0.00005) return paying > 0 ? { problem: "The folio owes nothing: take no payment" } : { plan: { kind: "even" } };
  if (balance < 0) return paying > 0 ? { problem: "The deposits pay the folio: the rest is refunded, take no payment" } : { plan: { kind: "refund", amount: round4(-balance) } };
  if (Math.abs(paying - balance) >= 0.00005) return { problem: `The payments come to ${paying}; the folio owes ${round4(balance)}` };
  return { plan: { kind: "pay", amount: round4(balance) } };
}

/** A refund taken from the deposits still held, newest first (pure). */
export function refundFromDeposits<T extends { id: string; available: number }>(deposits: readonly T[], amount: number): Array<{ id: string; amount: number }> {
  let left = round4(amount);
  const out: Array<{ id: string; amount: number }> = [];
  for (const deposit of [...deposits].reverse()) {
    if (left <= 0) break;
    const take = round4(Math.min(left, deposit.available));
    if (take <= 0) continue;
    out.push({ id: deposit.id, amount: take });
    left = round4(left - take);
  }
  return out;
}

/** The final sale's lines: one per unbilled open line, at its quantity and unit price (room nights at their posted amount). */
export function finalSaleLinesOf<T extends FolioLineLike & { description: string; quantity: number; unitPrice: number }>(lines: readonly T[]): Array<{ lineId: string; label: string; qty: number; price: number }> {
  return openLines(lines)
    .filter((line) => line.billedSaleId === null)
    .map((line) => {
      // A line's amount is its quantity × unit price; a line moved in keeps both. Should the two ever disagree, the amount wins.
      const exact = Math.abs(round4(line.quantity * line.unitPrice) - line.amount) < 0.00005;
      return { lineId: line._id, label: line.description.slice(0, 200), qty: exact ? line.quantity : 1, price: exact ? line.unitPrice : line.amount };
    });
}

/** BT H6 (D-790): why a folio cannot be settled on account, or null (pure). */
export function onAccountProblem(folio: { kind: string; status: string; payerCustomerId?: string | null; finalSaleId?: string | null }, held: { billedLines: number; money: number; unbilled: number }): string | null {
  if (folio.kind !== "company" || !folio.payerCustomerId) return "Only a company folio goes on the company's account";
  if (folio.status !== "open" || folio.finalSaleId) return "This folio is billed already: settle it at the desk";
  if (held.billedLines > 0) return "This folio holds charges its own sales billed: move them to a guest folio or void their sales first";
  if (Math.abs(held.money) >= 0.00005) return "This folio holds payments or deposits: settle it at the desk";
  if (!(held.unbilled > 0)) return "This folio has nothing to bill";
  return null;
}
