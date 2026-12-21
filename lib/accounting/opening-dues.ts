import "server-only";

import { and, desc, eq, gt, ne, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess, canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { addDays, businessDay, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customerReceiptAllocations, customerReceipts, openingDues, supplierPaymentAllocations, supplierPayments } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { actorValues, executorOf, idOf, inBranches } from "@/lib/accounting/books-db";
import { openingDueRecordOf, type OpeningDueRecord } from "@/lib/accounting/books-records";
import { postOpeningDueSafely } from "@/lib/accounting/post-events";
import { assertVisible, dayStartOf, isDuplicateKey, locationNames, OBJECT_ID, requireOpenBranch } from "@/lib/accounting/money-docs";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { findCustomerForSale } from "@/lib/customers/customers";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { adjustSupplierPayable } from "@/lib/suppliers/supplier-balances";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";

/**
 * Opening dues (G2, owner 2026-10-13): what a customer owed, or the business
 * owed a supplier, on the day it started keeping its books here — a balance
 * carried over from the old system, booked against `opening_balance_equity`
 * (a customer's: Dr AR / Cr opening equity; a supplier's: Dr opening equity /
 * Cr AP, each with the party, at the due's branch).
 *
 * From then on it is a due like any other: the customer's receipts and the
 * supplier's payments pay it (oldest first, or by hand), it is on their
 * statement and in the aging, in their balance cache and in the books
 * check's control. Never edited; reversed only while nothing has paid it.
 *
 * Who: `accounting.journal` (the same as an account's opening balance), at a
 * branch the actor works at.
 */

export type OpeningDueParty = "customer" | "supplier";

export interface OpeningDueActor {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  audit: AuditContext;
}

export type OpeningDueViewer = Omit<OpeningDueActor, "audit">;

export interface OpeningDueView {
  id: string;
  number: string;
  partyType: OpeningDueParty;
  party: { id: string; name: string };
  location: { id: string; name: string };
  day: string;
  dueDay: string;
  amount: number;
  due: number;
  paid: number;
  currency: string;
  reference?: string;
  note?: string;
  status: "posted" | "reversed";
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  createdBy?: string;
  createdAt: string;
  can: { reverse: boolean };
}

function viewWith(doc: OpeningDueRecord, viewer: OpeningDueViewer, names: Map<string, string>): OpeningDueView {
  const posted = doc.status === "posted";
  return {
    id: doc._id,
    number: doc.number,
    partyType: doc.partyType,
    party: { id: doc.partyId, name: doc.partyName },
    location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
    day: doc.day,
    dueDay: doc.dueDay,
    amount: doc.amount,
    due: doc.due,
    paid: posted ? quantizeToCurrency(doc.amount - doc.due, doc.currency) : 0,
    currency: doc.currency,
    ...(doc.reference ? { reference: doc.reference } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    status: doc.status,
    ...(doc.reversedAt ? { reversedAt: doc.reversedAt.toISOString() } : {}),
    ...(doc.reversedBy?.name ? { reversedBy: doc.reversedBy.name } : {}),
    ...(doc.reversalReason ? { reversalReason: doc.reversalReason } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    createdAt: doc.createdAt.toISOString(),
    can: {
      reverse:
        posted &&
        doc.due === doc.amount &&
        hasPermission(viewer.permissions, "accounting.journal") &&
        canAccessLocation(viewer.scope, doc.locationId),
    },
  };
}

async function viewsOf(docs: OpeningDueRecord[], viewer: OpeningDueViewer): Promise<OpeningDueView[]> {
  const names = await locationNames(docs.map((doc) => doc.locationId));
  return docs.map((doc) => viewWith(doc, viewer, names));
}

function assertCanWrite(actor: OpeningDueViewer): void {
  if (!hasPermission(actor.permissions, "accounting.journal")) throw new AuthorizationError("You cannot enter opening dues");
}

/** The customer or supplier, by kind (a validation error when unknown). */
async function requireParty(partyType: OpeningDueParty, partyId: string): Promise<{ id: string; name: string; paymentTermsDays: number }> {
  if (!OBJECT_ID.test(partyId)) throw new ValidationError({ partyId: ["Choose who owes it"] });
  if (partyType === "customer") {
    const customer = await findCustomerForSale(partyId);
    if (!customer) throw new ValidationError({ partyId: ["Unknown customer"] });
    return { id: customer.id, name: customer.name, paymentTermsDays: customer.paymentTermsDays ?? 0 };
  }
  const supplier = await findSupplierForPurchase(partyId);
  if (!supplier) throw new ValidationError({ partyId: ["Unknown supplier"] });
  return { id: supplier.id, name: supplier.name, paymentTermsDays: supplier.paymentTermsDays ?? 0 };
}

async function moveBalanceCache(doc: Pick<OpeningDueRecord, "partyType" | "partyId">, delta: number, tx: Tx, currency: string): Promise<void> {
  if (doc.partyType === "customer") await adjustCustomerDue(doc.partyId, delta, { tx, currency });
  else await adjustSupplierPayable(doc.partyId, delta, { tx, currency });
}

async function openingDueWhere(where: SQL, executor = getDb()): Promise<OpeningDueRecord | null> {
  const [row] = await executor.select().from(openingDues).where(where).limit(1);
  return row ? openingDueRecordOf(row) : null;
}

// ---------------------------------------------------------------------------
// Enter and reverse
// ---------------------------------------------------------------------------

export interface CreateOpeningDueInput {
  partyType: OpeningDueParty;
  partyId: string;
  locationId: string;
  /** The business day it stood on (today or before). */
  day: string;
  /** When it falls due; none = the day (a customer's) or the day plus the supplier's payment terms. */
  dueDay?: string | null;
  amount: number;
  reference?: string | null;
  note?: string | null;
  /** `<userId>:<Idempotency-Key>`: the same request enters it once. */
  requestKey?: string;
}

export async function createOpeningDue(input: CreateOpeningDueInput, actor: OpeningDueActor): Promise<OpeningDueView> {
  assertCanWrite(actor);
  try {
    assertLocationAccess(actor.scope, input.locationId);
  } catch {
    throw new AuthorizationError("You can only enter an opening due at a branch you work at");
  }
  if (input.requestKey) {
    const existing = await openingDueWhere(eq(openingDues.requestKey, input.requestKey));
    if (existing) return (await viewsOf([existing], actor))[0]!;
  }
  const [party, , ctx] = await Promise.all([requireParty(input.partyType, input.partyId), requireOpenBranch(input.locationId), accountingContext()]);
  const date = dayStartOf(input.day, ctx.timezone, businessDay(new Date(), ctx.timezone));
  const dueDay = input.dueDay || addDays(input.day, party.paymentTermsDays);
  if (!isDay(dueDay)) throw new ValidationError({ dueDay: ["Choose a date"] });
  if (dueDay < input.day) throw new ValidationError({ dueDay: ["It cannot fall due before the day it stood on"] });
  const amount = quantizeToCurrency(Number(input.amount), ctx.currency);
  if (!(amount > 0) || !Number.isFinite(amount)) throw new ValidationError({ amount: ["Enter what is owed"] });
  const number = await nextDocumentNumberFor("openingDue", { seedFrom: { column: openingDues.number } });
  const createdBy = actorValues(actor);

  let saved: OpeningDueRecord;
  try {
    saved = await withTransaction("accounting.opening_due", async (tx) => {
      const [created] = await tx
        .insert(openingDues)
        .values({
          number,
          partyType: input.partyType,
          partyId: idOf(party.id),
          partyName: party.name,
          locationId: idOf(input.locationId),
          day: input.day,
          date,
          dueDay,
          amount,
          due: amount,
          currency: ctx.currency,
          reference: input.reference?.trim() || null,
          note: input.note?.trim() || null,
          status: "posted",
          createdByUserId: createdBy.userId,
          createdByName: createdBy.name,
          requestKey: input.requestKey ?? null,
        })
        .returning();
      await moveBalanceCache({ partyType: input.partyType, partyId: idOf(party.id) }, amount, tx, ctx.currency);
      return openingDueRecordOf(created!);
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await openingDueWhere(eq(openingDues.requestKey, input.requestKey));
      if (winner) return (await viewsOf([winner], actor))[0]!;
    }
    throw error;
  }

  // accounting: opening_due (a customer's: Dr AR / Cr opening_balance_equity; a supplier's: Dr opening_balance_equity / Cr AP)
  await postOpeningDueSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "openingDue",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Opening due ${saved.number}: ${saved.partyName} ${saved.partyType === "customer" ? "owed" : "was owed"} ${saved.amount} ${saved.currency} on ${saved.day}`,
      after: { partyType: saved.partyType, amount: saved.amount, day: saved.day, dueDay: saved.dueDay },
    },
  });
  return (await viewsOf([saved], actor))[0]!;
}

/** The documents that paid part of an opening due, by number (to say what to reverse first). */
async function payersOf(doc: OpeningDueRecord): Promise<string[]> {
  const db = getDb();
  const rows =
    doc.partyType === "customer"
      ? await db
          .selectDistinct({ number: customerReceipts.number })
          .from(customerReceipts)
          .innerJoin(customerReceiptAllocations, eq(customerReceiptAllocations.receiptId, customerReceipts._id))
          .where(and(eq(customerReceiptAllocations.openingDueId, doc._id), eq(customerReceipts.status, "posted")))
      : await db
          .selectDistinct({ number: supplierPayments.number })
          .from(supplierPayments)
          .innerJoin(supplierPaymentAllocations, eq(supplierPaymentAllocations.supplierPaymentId, supplierPayments._id))
          .where(and(eq(supplierPaymentAllocations.openingDueId, doc._id), ne(supplierPayments.status, "reversed")));
  return rows.map((row) => row.number);
}

/**
 * Takes a wrong opening due back (the mirror of its journal, dated now) and
 * the amount off the party's balance cache. Only while nothing has paid it:
 * reverse those receipts or payments first. Once only.
 */
export async function reverseOpeningDue(id: string, input: { reason: string }, actor: OpeningDueActor): Promise<OpeningDueView> {
  assertCanWrite(actor);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the opening due is reversed"] });
  const current = await loadOpeningDue(id, actor);
  if (current.status === "reversed") return (await viewsOf([current], actor))[0]!;
  if (!canAccessLocation(actor.scope, current.locationId)) throw new AuthorizationError("This opening due is at a branch you do not work at");
  if (current.due !== current.amount) {
    const payers = await payersOf(current);
    throw new ConflictError(`${payers.join(", ") || "A payment"} paid part of ${current.number}: reverse that first`);
  }
  const reversedBy = actorValues(actor);
  const saved = await withTransaction("accounting.opening_due.reverse", async (tx) => {
    const [row] = await tx
      .update(openingDues)
      .set({ status: "reversed", due: 0, reversedAt: new Date(), reversedByUserId: reversedBy.userId, reversedByName: reversedBy.name, reversalReason: reason })
      .where(and(eq(openingDues._id, current._id), eq(openingDues.status, "posted"), eq(openingDues.due, current.amount)))
      .returning();
    if (!row) throw new ConflictError(`${current.number} was paid or reversed meanwhile. Reload and try again.`);
    const claimed = openingDueRecordOf(row);
    await moveBalanceCache(claimed, -claimed.amount, tx, claimed.currency);
    return claimed;
  });
  // accounting: opening_due (reversed: the mirror of its journal, dated with the due itself)
  await postOpeningDueSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "openingDue",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number} (${saved.partyName}): ${reason}` },
  });
  return (await viewsOf([saved], actor))[0]!;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/** The opening due, if the viewer may see its branch (404 otherwise). */
export async function loadOpeningDue(id: string, viewer: Pick<OpeningDueViewer, "scope">): Promise<OpeningDueRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Opening due");
  const doc = await openingDueWhere(eq(openingDues._id, idOf(id)));
  if (!doc) throw new NotFoundError("Opening due");
  assertVisible(viewer.scope, doc.locationId, "Opening due");
  return doc;
}

/** A customer's or supplier's opening dues at the viewer's branches, newest first; `open`: only what is still owed. */
export async function listOpeningDues(
  query: { partyType: OpeningDueParty; partyId: string; open?: boolean },
  viewer: OpeningDueViewer,
): Promise<{ currency: string; items: OpeningDueView[] }> {
  if (!OBJECT_ID.test(query.partyId)) throw new NotFoundError(query.partyType === "customer" ? "Customer" : "Supplier");
  const [{ currency }, rows] = await Promise.all([
    accountingContext(),
    getDb()
      .select()
      .from(openingDues)
      .where(
        and(
          eq(openingDues.partyType, query.partyType),
          eq(openingDues.partyId, idOf(query.partyId)),
          query.open ? and(eq(openingDues.status, "posted"), gt(openingDues.due, 0)) : undefined,
          inBranches(viewer.scope, openingDues.locationId),
        ),
      )
      .orderBy(desc(openingDues.day), desc(openingDues._id))
      .limit(500),
  ]);
  return { currency, items: await viewsOf(rows.map(openingDueRecordOf), viewer) };
}

// ---------------------------------------------------------------------------
// Paid by receipts and payments (customer-receipts.ts, supplier-payments.ts)
// ---------------------------------------------------------------------------

/** A party's opening dues still owed at the branches the scope reaches, as this transaction sees them. */
export async function openOpeningDuesIn(
  tx: Tx | null,
  partyType: OpeningDueParty,
  partyId: string | { toString(): string },
  scope: LocationScope,
): Promise<OpeningDueRecord[]> {
  const rows = await executorOf(tx)
    .select()
    .from(openingDues)
    .where(
      and(
        eq(openingDues.partyType, partyType),
        eq(openingDues.partyId, idOf(partyId)),
        eq(openingDues.status, "posted"),
        gt(openingDues.due, 0),
        inBranches(scope, openingDues.locationId),
      ),
    );
  return rows.map(openingDueRecordOf);
}

/** Pays an opening due: a compare-and-set on the due this transaction read. */
export async function payOpeningDue(tx: Tx, doc: { _id: unknown; number: string; due: number }, amount: number, currency: string): Promise<void> {
  const due = quantizeToCurrency(doc.due - amount, currency);
  if (due < 0) throw new ConflictError(`${doc.number} owes ${doc.due}: it cannot take ${amount}`);
  const updated = await tx
    .update(openingDues)
    .set({ due })
    .where(and(eq(openingDues._id, idOf(doc._id)), eq(openingDues.status, "posted"), eq(openingDues.due, doc.due)))
    .returning({ id: openingDues._id });
  if (updated.length !== 1) throw new ConflictError(`${doc.number} was paid or changed meanwhile. Reload and try again.`);
}

/** Puts back what a reversed receipt or payment had paid of an opening due. */
export async function restoreOpeningDue(tx: Tx, id: unknown, amount: number, currency: string): Promise<void> {
  const doc = id ? await openingDueWhere(eq(openingDues._id, idOf(id)), tx) : null;
  if (!doc) throw new ConflictError("An opening due this paid is missing");
  const due = quantizeToCurrency(doc.due + amount, currency);
  if (doc.status !== "posted" || due > doc.amount) throw new ConflictError(`${doc.number} shows more owed than it was`);
  const updated = await tx
    .update(openingDues)
    .set({ due })
    .where(and(eq(openingDues._id, doc._id), eq(openingDues.status, "posted"), eq(openingDues.due, doc.due)))
    .returning({ id: openingDues._id });
  if (updated.length !== 1) throw new ConflictError(`${doc.number} was paid or changed meanwhile. Reload and try again.`);
}
