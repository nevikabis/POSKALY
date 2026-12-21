import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, sales, supplierBills, suppliers, wholesaleNotes, WHOLESALE_NOTE_REASONS, type WholesaleNoteReason } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { accountingContext } from "../../accounting/accounting-context";
import { postEventSafely } from "../../accounting/post-events";
import { postingsQueued, queuePosting } from "@/lib/port-shims/posting-queue";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { audit, type AuditContext } from "../../audit";
import { adjustCustomerDue } from "../../customers/customer-balances";
import { businessDay } from "../../dates/business-time";
import { isValidId, newId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";
import { nextDocumentNumber, prepareDocumentNumber } from "@/lib/port-shims/numbering";
import { billPaymentState } from "../../purchasing/bill-rules";
import { adjustSupplierPayable } from "../../suppliers/supplier-balances";
import { creditNotesOn } from "../credit/credit-hold";
import { noteDueEffect, noteIssueProblem, notePrefix, noteVoidProblem, salePaymentStateAfter, type NoteKind, type NoteParty } from "./note-rules";

/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md "Credit note / Debit note"): standalone credit and debit notes
 * for customers (against a sale) and suppliers (against a supplier bill). The rules are note-rules.ts. Each note, in one
 * unit of work (REPEATABLE READ, retried):
 *
 *   1. the invoice's open due moves, a compare-and-set on what was read (a sale's `due` and payment state; a bill's
 *      `credited_amount`, `due_amount` and status, as a purchase return's credit moves them, purchase-returns.ts);
 *   2. the party's balance cache moves with it (`adjustCustomerDue`, `adjustSupplierPayable`);
 *   3. the number is taken (CN-, DN-, SDN-, SCN-), right before the note's row;
 *   4. the posting is queued (`wholesale_note`, note-postings.ts), posted after the commit by the accounting job.
 *
 * No stock moves. A retry with the same `requestKey` returns the first note and moves nothing again. A void puts the due
 * back and the books get the mirror; a note is never deleted. Settings → POS "Credit and debit notes" must be on.
 *
 * Who: a customer's notes `customers.manage_credit`; a supplier's `purchasing.bill`.
 */

export const WHOLESALE_NOTE_EVENT = "wholesale_note";

export interface NoteActor {
  userId: string | null;
  permissions: readonly string[];
  isOwner?: boolean;
  audit: AuditContext;
}

export interface IssueNoteInput {
  kind: NoteKind;
  /** The sale (customer) or supplier bill (supplier) it corrects. */
  invoiceId: string;
  amount: number;
  reason: WholesaleNoteReason;
  note?: string | null;
  requestKey?: string | null;
}

export interface WholesaleNoteView {
  id: string;
  number: string;
  party: NoteParty;
  kind: NoteKind;
  partyId: string;
  partyName: string;
  invoiceId: string;
  invoiceNumber: string;
  reason: WholesaleNoteReason;
  note: string | null;
  amount: number;
  currency: string;
  day: string;
  issuedAt: string;
  status: "issued" | "void";
  voidedAt: string | null;
  voidReason: string | null;
}

const PERMISSION: Record<NoteParty, string> = { customer: "customers.manage_credit", supplier: "purchasing.bill" };

function requireRight(party: NoteParty, actor: NoteActor): void {
  if (actor.isOwner === true) return;
  if (!hasPermission([...actor.permissions], PERMISSION[party])) throw new AuthorizationError(party === "customer" ? "You cannot issue customer notes" : "You cannot issue supplier notes");
}

async function requireNotesOn(): Promise<void> {
  if (!(await creditNotesOn())) throw new ValidationError('Turn on Settings → POS "Credit and debit notes" first');
}

const userOf = (actor: NoteActor) => (actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null);

function idOrNotFound(value: string, what: string): string {
  const id = String(value ?? "").trim().toLowerCase();
  if (!isValidId(id)) throw new NotFoundError(what);
  return id;
}

function cleanInput(input: IssueNoteInput, currency: string) {
  const errors: Record<string, string[]> = {};
  if (input.kind !== "credit" && input.kind !== "debit") (errors.kind ??= []).push("Credit or debit");
  if (!WHOLESALE_NOTE_REASONS.includes(input.reason)) (errors.reason ??= []).push(`One of ${WHOLESALE_NOTE_REASONS.join(", ")}`);
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!Number.isFinite(amount) || amount <= 0) (errors.amount ??= []).push("Enter an amount above zero");
  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  if (note && note.length > 500) (errors.note ??= []).push("At most 500 characters");
  const requestKey = typeof input.requestKey === "string" && input.requestKey.trim() ? input.requestKey.trim().slice(0, 200) : null;
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { amount, note, requestKey };
}

async function byRequestKey(requestKey: string | null): Promise<WholesaleNoteView | null> {
  if (!requestKey) return null;
  const [row] = await db.select({ id: wholesaleNotes._id }).from(wholesaleNotes).where(eq(wholesaleNotes.requestKey, requestKey)).limit(1);
  return row ? getWholesaleNote(row.id) : null;
}

/** Issues a customer's credit or debit note on one of their sales. */
export async function issueCustomerNote(input: IssueNoteInput, actor: NoteActor): Promise<WholesaleNoteView> {
  return issueNote("customer", input, actor);
}

/** Issues a debit note to a supplier, or records the supplier's credit note, on one of their bills. */
export async function issueSupplierNote(input: IssueNoteInput, actor: NoteActor): Promise<WholesaleNoteView> {
  return issueNote("supplier", input, actor);
}

async function issueNote(party: NoteParty, input: IssueNoteInput, actor: NoteActor): Promise<WholesaleNoteView> {
  requireRight(party, actor);
  await requireNotesOn();
  const { currency, timezone } = await accountingContext();
  const clean = cleanInput(input, currency);
  const replay = await byRequestKey(clean.requestKey);
  if (replay) return replay;
  const invoiceId = idOrNotFound(input.invoiceId, party === "customer" ? "Sale" : "Supplier bill");
  const prefix = notePrefix(party, input.kind);
  const kind = `wholesaleNote:${party}:${input.kind}`;
  await prepareDocumentNumber({ kind, prefix, seedFrom: { column: wholesaleNotes.number } });
  let id: string;
  try {
    id = await withTransaction(`wholesale.note.${party}.${input.kind}`, async (tx) => {
      const now = new Date();
      const moved = party === "customer" ? await moveSaleDue(tx, invoiceId, input.kind, clean.amount, currency) : await moveBillCredit(tx, invoiceId, input.kind, clean.amount, currency);
      const number = await nextDocumentNumber({ kind, prefix, seedFrom: { column: wholesaleNotes.number }, tx });
      const [row] = await tx
        .insert(wholesaleNotes)
        .values({
          _id: newId(),
          number,
          party,
          kind: input.kind,
          partyId: moved.partyId,
          invoiceId,
          invoiceNumber: moved.invoiceNumber,
          locationId: moved.locationId,
          reason: input.reason,
          note: clean.note,
          amount: clean.amount,
          currency,
          day: businessDay(now, timezone),
          issuedAt: now,
          issuedBy: userOf(actor),
          requestKey: clean.requestKey,
        })
        .returning({ id: wholesaleNotes._id });
      await audit(
        actor.audit,
        {
          action: "CREATE",
          resource: party,
          resourceId: moved.partyId,
          resourceName: moved.partyName,
          changes: { after: { number, kind: input.kind, invoice: moved.invoiceNumber, amount: clean.amount, reason: input.reason }, summary: `${number}: ${input.kind} note of ${clean.amount} ${currency} on ${moved.invoiceNumber}` },
        },
        { tx },
      );
      await queuePosting(tx, WHOLESALE_NOTE_EVENT, row!.id);
      return row!.id;
    });
  } catch (error) {
    // A retry raced the first: the first one's note stands.
    if (clean.requestKey && isUniqueViolation(error)) {
      const first = await byRequestKey(clean.requestKey);
      if (first) return first;
    }
    throw error;
  }
  if (!postingsQueued()) await postEventSafely(WHOLESALE_NOTE_EVENT, id);
  return getWholesaleNote(id);
}

interface Moved {
  partyId: string;
  partyName: string;
  invoiceNumber: string;
  locationId: string | null;
}

/** A customer's note: the sale's due moves (compare-and-set on the due read), and the customer's due cache with it. */
async function moveSaleDue(tx: Tx, saleId: string, kind: NoteKind, amount: number, currency: string, voiding = false): Promise<Moved> {
  const [sale] = await tx
    .select({ number: sales.number, customerId: sales.customerId, locationId: sales.locationId, total: sales.total, due: sales.due, status: sales.status, customerName: customers.name })
    .from(sales)
    .leftJoin(customers, eq(customers._id, sales.customerId))
    .where(eq(sales._id, saleId))
    .limit(1);
  if (!sale) throw new NotFoundError("Sale");
  if (!sale.customerId) throw new ValidationError("A note is for a named customer's sale");
  const due = Number(sale.due);
  const total = Number(sale.total);
  if (!voiding) {
    const problem = noteIssueProblem("customer", kind, amount, { total, due, voided: sale.status === "voided" });
    if (problem) throw new ValidationError({ amount: [problem] });
  }
  const effect = (voiding ? -1 : 1) * noteDueEffect("customer", kind, amount);
  const after = quantizeToCurrency(due + effect, currency);
  if (after < 0) throw new ConflictError("The sale was paid meanwhile. Look it up again.");
  const state = salePaymentStateAfter(after, total);
  const settled = await tx
    .update(sales)
    .set({ due: after, paymentStatus: state.paymentStatus, dueKind: state.dueKind })
    .where(and(eq(sales._id, saleId), eq(sales.due, sale.due), sql`${sales.status} <> 'voided'`))
    .returning({ id: sales._id });
  if (settled.length !== 1) throw new ConflictError(`${sale.number} changed meanwhile. Look it up again.`);
  await adjustCustomerDue(sale.customerId, effect, { tx, currency });
  return { partyId: sale.customerId, partyName: sale.customerName ?? "", invoiceNumber: sale.number, locationId: sale.locationId ?? null };
}

/**
 * A supplier's note: the bill's `credited_amount` grows (or, at a void, comes back down) as a purchase return's credit,
 * and its due and status follow (`billPaymentState`); the supplier's payable moves the other way.
 */
async function moveBillCredit(tx: Tx, billId: string, kind: NoteKind, amount: number, currency: string, voiding = false): Promise<Moved> {
  const [bill] = await tx
    .select({
      number: supplierBills.number,
      supplierId: supplierBills.supplierId,
      locationId: supplierBills.locationId,
      total: supplierBills.total,
      paidAmount: supplierBills.paidAmount,
      creditedAmount: supplierBills.creditedAmount,
      dueAmount: supplierBills.dueAmount,
      status: supplierBills.status,
      supplierName: suppliers.name,
    })
    .from(supplierBills)
    .leftJoin(suppliers, eq(suppliers._id, supplierBills.supplierId))
    .where(eq(supplierBills._id, billId))
    .limit(1);
  if (!bill) throw new NotFoundError("Supplier bill");
  if (!voiding) {
    const problem = noteIssueProblem("supplier", kind, amount, { total: Number(bill.total), due: Number(bill.dueAmount), voided: bill.status === "void" });
    if (problem) throw new ValidationError({ amount: [problem] });
  }
  const effect = (voiding ? -1 : 1) * noteDueEffect("supplier", kind, amount);
  const creditedAmount = quantizeToCurrency(Number(bill.creditedAmount ?? 0) - effect, currency);
  if (creditedAmount < 0) throw new ConflictError(`${bill.number} changed meanwhile. Look it up again.`);
  const state = billPaymentState({ total: Number(bill.total), paidAmount: Number(bill.paidAmount ?? 0), creditedAmount }, currency);
  const moved = await tx
    .update(supplierBills)
    .set({ creditedAmount, dueAmount: state.dueAmount, status: state.status })
    .where(and(eq(supplierBills._id, billId), eq(supplierBills.creditedAmount, bill.creditedAmount ?? 0), sql`${supplierBills.status} <> 'void'`))
    .returning({ id: supplierBills._id });
  if (moved.length !== 1) throw new ConflictError(`${bill.number} changed meanwhile. Look it up again.`);
  await adjustSupplierPayable(bill.supplierId, effect, { tx, currency });
  return { partyId: String(bill.supplierId), partyName: bill.supplierName ?? "", invoiceNumber: bill.number, locationId: bill.locationId ?? null };
}

/** Voids a note: its invoice's due goes back, the books get the mirror dated now. A reason is required. */
export async function voidWholesaleNote(noteIdRaw: string, input: { reason?: string | null }, actor: NoteActor): Promise<WholesaleNoteView> {
  const noteId = idOrNotFound(noteIdRaw, "Note");
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 3 || reason.length > 500) throw new ValidationError({ reason: ["3 to 500 characters"] });
  const [found] = await db.select({ party: wholesaleNotes.party }).from(wholesaleNotes).where(eq(wholesaleNotes._id, noteId)).limit(1);
  if (!found) throw new NotFoundError("Note");
  requireRight(found.party, actor);
  const { currency } = await accountingContext();
  await withTransaction("wholesale.note.void", async (tx) => {
    const [note] = await tx.select().from(wholesaleNotes).where(eq(wholesaleNotes._id, noteId)).for("update").limit(1);
    if (!note) throw new NotFoundError("Note");
    const invoice =
      note.party === "customer"
        ? await tx.select({ due: sales.due, voided: sql<boolean>`${sales.status} = 'voided'` }).from(sales).where(eq(sales._id, note.invoiceId)).limit(1)
        : await tx.select({ due: supplierBills.dueAmount, voided: sql<boolean>`${supplierBills.status} = 'void'` }).from(supplierBills).where(eq(supplierBills._id, note.invoiceId)).limit(1);
    const problem = noteVoidProblem({ party: note.party, kind: note.kind, amount: Number(note.amount), status: note.status }, Number(invoice[0]?.due ?? 0), Boolean(invoice[0]?.voided));
    if (problem) throw new ConflictError(problem);
    if (note.party === "customer") await moveSaleDue(tx, note.invoiceId, note.kind, Number(note.amount), currency, true);
    else await moveBillCredit(tx, note.invoiceId, note.kind, Number(note.amount), currency, true);
    const now = new Date();
    await tx.update(wholesaleNotes).set({ status: "void", voidedAt: now, voidedBy: userOf(actor), voidReason: reason, updatedAt: now }).where(eq(wholesaleNotes._id, noteId));
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: note.party, resourceId: note.partyId, changes: { before: { status: "issued" }, after: { status: "void", reason }, summary: `${note.number} voided: ${reason}` } }, { tx });
    await queuePosting(tx, WHOLESALE_NOTE_EVENT, noteId);
  });
  if (!postingsQueued()) await postEventSafely(WHOLESALE_NOTE_EVENT, noteId);
  return getWholesaleNote(noteId);
}

function viewOf(row: typeof wholesaleNotes.$inferSelect, partyName: string): WholesaleNoteView {
  return {
    id: row._id,
    number: row.number,
    party: row.party,
    kind: row.kind,
    partyId: row.partyId,
    partyName,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoiceNumber,
    reason: row.reason,
    note: row.note ?? null,
    amount: Number(row.amount),
    currency: row.currency,
    day: String(row.day),
    issuedAt: row.issuedAt.toISOString(),
    status: row.status,
    voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
    voidReason: row.voidReason ?? null,
  };
}

async function partyNameOf(party: NoteParty, id: string): Promise<string> {
  const table = party === "customer" ? customers : suppliers;
  const [row] = await db.select({ name: table.name }).from(table).where(eq(table._id, id)).limit(1);
  return row?.name ?? "";
}

export async function getWholesaleNote(noteIdRaw: string): Promise<WholesaleNoteView> {
  const noteId = idOrNotFound(noteIdRaw, "Note");
  const [row] = await db.select().from(wholesaleNotes).where(eq(wholesaleNotes._id, noteId)).limit(1);
  if (!row) throw new NotFoundError("Note");
  return viewOf(row, await partyNameOf(row.party, row.partyId));
}

/** The notes of one party side, newest first; optionally one party or one invoice (at most 200). */
export async function listWholesaleNotes(query: { party: NoteParty; partyId?: string | null; invoiceId?: string | null }): Promise<{ items: WholesaleNoteView[] }> {
  const partyId = query.partyId && isValidId(query.partyId) ? query.partyId.toLowerCase() : null;
  const invoiceId = query.invoiceId && isValidId(query.invoiceId) ? query.invoiceId.toLowerCase() : null;
  const rows = await db
    .select()
    .from(wholesaleNotes)
    .where(and(eq(wholesaleNotes.party, query.party), partyId ? eq(wholesaleNotes.partyId, partyId) : undefined, invoiceId ? eq(wholesaleNotes.invoiceId, invoiceId) : undefined))
    .orderBy(desc(wholesaleNotes.issuedAt))
    .limit(200);
  const names = new Map<string, string>();
  for (const id of new Set(rows.map((row) => row.partyId))) names.set(id, await partyNameOf(query.party, id));
  return { items: rows.map((row) => viewOf(row, names.get(row.partyId) ?? "")) };
}
