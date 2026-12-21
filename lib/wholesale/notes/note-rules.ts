/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md "Credit note / Debit note"): the pure rules of the notes.
 * Money only, never stock: a note corrects an invoice's money (a wrong price, a short supply, an allowance, a price
 * difference) after it was issued.
 *
 *   customer credit (CN-)   the customer owes less: the sale's open due comes down (at most what it still owes);
 *                           Dr Sales returns / Cr Accounts receivable.
 *   customer debit  (DN-)   the customer owes more: the sale's due goes up (at most the sale's total);
 *                           Dr Accounts receivable / Cr Sales revenue.
 *   supplier debit  (SDN-)  the business's claim on a supplier (a price difference, a short supply): the bill's due comes
 *                           down as a purchase return's credit does (`credited_amount`); Dr Accounts payable / Cr Purchase
 *                           price variance.
 *   supplier credit (SCN-)  the supplier's own credit note, recorded: the same effect as a debit note, the supplier's
 *                           reference in the note.
 *
 * Voided, never deleted: the void puts the due back (a customer debit note only while its amount is still owed) and the
 * books get the mirror, dated the void. Runtime-free.
 */

export type NoteParty = "customer" | "supplier";
export type NoteKind = "credit" | "debit";

export const NOTE_PREFIXES: Readonly<Record<`${NoteParty}:${NoteKind}`, string>> = Object.freeze({
  "customer:credit": "CN-",
  "customer:debit": "DN-",
  "supplier:debit": "SDN-",
  "supplier:credit": "SCN-",
});

export function notePrefix(party: NoteParty, kind: NoteKind): string {
  return NOTE_PREFIXES[`${party}:${kind}`];
}

/**
 * How the note moves the invoice's open due (and the party's balance): negative lowers it. A customer's debit note raises
 * what they owe; every other note lowers the invoice's due (a supplier's debit or credit note both lower what the business
 * owes).
 */
export function noteDueEffect(party: NoteParty, kind: NoteKind, amount: number): number {
  return party === "customer" && kind === "debit" ? amount : -amount;
}

export interface NoteInvoiceFacts {
  /** The invoice's total (the sale's, the bill's). */
  total: number;
  /** What it still owes. */
  due: number;
  /** Voided (a sale) or void (a bill). */
  voided: boolean;
}

/** Why a note of `amount` cannot be issued on the invoice, or null. Amounts in the currency's units, already rounded. */
export function noteIssueProblem(party: NoteParty, kind: NoteKind, amount: number, invoice: NoteInvoiceFacts): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return "Enter an amount above zero";
  if (invoice.voided) return "The invoice is voided";
  if (noteDueEffect(party, kind, amount) < 0) {
    if (invoice.due <= 0) return "The invoice owes nothing: give the money back as a refund or a return instead";
    if (amount > invoice.due + 1e-9) return `At most ${invoice.due} is still owed on this invoice`;
    return null;
  }
  if (amount > invoice.total + 1e-9) return `A debit note on this invoice is at most its total (${invoice.total})`;
  return null;
}

/** Why the note cannot be voided now, or null. `invoiceDue`: what its invoice owes now. */
export function noteVoidProblem(note: { party: NoteParty; kind: NoteKind; amount: number; status: "issued" | "void" }, invoiceDue: number, invoiceVoided: boolean): string | null {
  if (note.status === "void") return "This note is voided already";
  if (invoiceVoided) return "The invoice is voided";
  // A customer's debit note comes off its sale's due: only while that much is still owed.
  if (note.party === "customer" && note.kind === "debit" && invoiceDue + 1e-9 < note.amount) return "This debit note was paid: issue a credit note instead";
  return null;
}

/** The sale's payment state once its due is `due`. */
export function salePaymentStateAfter(due: number, total: number): { paymentStatus: "paid" | "partially_paid" | "unpaid"; dueKind: "credit" | null } {
  if (due <= 0) return { paymentStatus: "paid", dueKind: null };
  return { paymentStatus: due >= total ? "unpaid" : "partially_paid", dueKind: "credit" };
}
