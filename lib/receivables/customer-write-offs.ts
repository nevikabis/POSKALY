import "server-only";

import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { idOf, isDuplicateKeyError } from "@/lib/accounting/books-db";
import { openingDueRecordOf } from "@/lib/accounting/books-records";
import { locationNames, OBJECT_ID } from "@/lib/accounting/money-docs";
import { payOpeningDue, restoreOpeningDue } from "@/lib/accounting/opening-dues";
import { postCustomerWriteOffSafely } from "@/lib/accounting/post-events";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { customerWriteOffLines, customerWriteOffs, openingDues, saleReturns, sales } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import type { ReceiptActor, ReceiptViewer } from "@/lib/receivables/customer-receipts";
import {
  actorColumns,
  customerWriteOffsOf,
  insertCustomerWriteOff,
  readCustomerWriteOff,
  readCustomerWriteOffByRequestKey,
  type CustomerWriteOffLineRecord,
  type CustomerWriteOffRecord,
  type ReceiptActorRecord,
  type WriteOffKind,
} from "@/lib/receivables/receipt-records";

/**
 * Money review gap 1: writing off what a customer owes. Two doors, one
 * mechanism:
 *
 * - the receipt form settles a due for less: what the receipt pays comes off
 *   it, and the rest is written off with the receipt, in its transaction
 *   (`settlement`, a discount for paying; `recordCustomerReceipt`);
 * - the customer's page writes off open dues that will never be paid
 *   (`bad_debt`, `writeOffCustomerDues`).
 *
 * Each line takes its amount off one credit sale's due (or opening due's),
 * a compare-and-set on the due this transaction read, as a receipt's
 * allocation does — but the money never came, so the sale's `paidAmount`
 * stays and `writtenOffAmount` grows, and no balance hook runs (loyalty
 * points follow money). The customer's due cache comes down with it. The
 * aging, the statement, a credit-limit check and the books' AR control
 * (reliability.ts) all read those dues, and the journal is Dr `bad_debts` /
 * Cr AR at each due's own branch.
 *
 * Undone as a whole by someone with `accounting.reverse`
 * (`reverseCustomerWriteOff`): every line goes back on its due and the books
 * get the mirror, dated then. Reversing the receipt a settlement came with
 * undoes it too. A sale with a write-off is not voided (sale-hooks.ts).
 *
 * Who: `accounting.write_off`, at the branches of every due written off.
 */

export const WRITE_OFF_PERMISSION = "accounting.write_off";

export interface WriteOffDueInput {
  saleId?: string;
  openingDueId?: string;
  amount: number;
}

export interface CustomerWriteOffView {
  id: string;
  kind: WriteOffKind;
  customer: { id: string; name: string };
  receipt: { id: string; number: string } | null;
  writtenOffAt: string;
  amount: number;
  currency: string;
  reason: string;
  lines: Array<{ id: string; saleId: string | null; openingDueId: string | null; number: string; location: { id: string; name: string }; amount: number }>;
  status: "posted" | "reversed";
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  createdBy?: string;
  can: { reverse: boolean };
}

/** Every branch the write-off touches is the viewer's. */
function reachable(doc: Pick<CustomerWriteOffRecord, "lines">, scope: LocationScope): boolean {
  return scope.locationIds === null || doc.lines.every((row) => canAccessLocation(scope, String(row.locationId)));
}

function viewWith(doc: CustomerWriteOffRecord, viewer: ReceiptViewer, names: Map<string, string>): CustomerWriteOffView {
  return {
    id: String(doc._id),
    kind: doc.kind,
    customer: { id: String(doc.customerId), name: doc.customerName },
    receipt: doc.receiptId ? { id: String(doc.receiptId), number: doc.receiptNumber ?? "" } : null,
    writtenOffAt: doc.writtenOffAt.toISOString(),
    amount: doc.amount,
    currency: doc.currency,
    reason: doc.reason,
    lines: doc.lines.map((row) => ({
      id: String(row._id),
      saleId: row.saleId ? String(row.saleId) : null,
      openingDueId: row.openingDueId ? String(row.openingDueId) : null,
      number: row.number,
      location: { id: String(row.locationId), name: names.get(String(row.locationId)) ?? "" },
      amount: row.amount,
    })),
    status: doc.status,
    ...(doc.reversedAt ? { reversedAt: doc.reversedAt.toISOString() } : {}),
    ...(doc.reversedBy?.name ? { reversedBy: doc.reversedBy.name } : {}),
    ...(doc.reversalReason ? { reversalReason: doc.reversalReason } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    can: { reverse: doc.status === "posted" && hasPermission(viewer.permissions, "accounting.reverse") && reachable(doc, viewer.scope) },
  };
}

async function viewsOf(docs: CustomerWriteOffRecord[], viewer: ReceiptViewer): Promise<CustomerWriteOffView[]> {
  const names = await locationNames(docs.flatMap((doc) => doc.lines.map((row) => row.locationId)));
  return docs.map((doc) => viewWith(doc, viewer, names));
}

// ---------------------------------------------------------------------------
// The mechanism, inside the caller's transaction
// ---------------------------------------------------------------------------

/**
 * Takes each amount off its due, as this transaction reads it, and records the
 * write-off. Every due is the customer's, open (a credit sale not voided, an
 * opening due posted), at a branch in `scope`, and owes at least what comes
 * off it. Throws a ValidationError naming the line otherwise; a ConflictError
 * when a due moved meanwhile.
 */
export async function writeOffDuesInSession(
  tx: Tx,
  params: {
    id?: string;
    customer: { id: string; name: string };
    kind: WriteOffKind;
    dues: readonly WriteOffDueInput[];
    reason: string;
    at: Date;
    currency: string;
    scope: LocationScope;
    by: ReceiptActorRecord;
    receipt?: { id: string; number: string } | null;
    requestKey?: string;
  },
): Promise<CustomerWriteOffRecord> {
  const q = (value: number) => quantizeToCurrency(value, params.currency);
  const seen = new Set<string>();
  const lines: CustomerWriteOffLineRecord[] = [];
  for (const [index, due] of params.dues.entries()) {
    const field = due.saleId ? "saleId" : "openingDueId";
    const id = due.saleId ?? due.openingDueId ?? "";
    const fail = (message: string): never => {
      throw new ValidationError({ [`dues.${index}.${field}`]: [message] });
    };
    if (!OBJECT_ID.test(id) || seen.has(id)) fail("Choose each due once");
    seen.add(id);
    const amount = q(Number(due.amount));
    if (!(amount > 0)) fail("Write off more than zero");
    if (due.saleId) {
      const [sale] = await tx
        .select({
          _id: sales._id,
          number: sales.number,
          customerId: sales.customerId,
          locationId: sales.locationId,
          status: sales.status,
          dueKind: sales.dueKind,
          due: sales.due,
          writtenOffAmount: sales.writtenOffAmount,
        })
        .from(sales)
        .where(eq(sales._id, idOf(id)))
        .limit(1);
      if (!sale || String(sale.customerId) !== params.customer.id) fail("This sale is not this customer's");
      if (!canAccessLocation(params.scope, String(sale!.locationId))) fail(`${sale!.number} is at a branch you do not work at`);
      if (sale!.status === "voided" || sale!.dueKind !== "credit" || !(sale!.due > 0)) fail(`${sale!.number} has no credit due left to write off`);
      if (amount > q(sale!.due)) fail(`${sale!.number} owes only ${sale!.due}`);
      const remaining = q(sale!.due - amount);
      const updated = await tx
        .update(sales)
        .set({
          due: remaining,
          writtenOffAmount: q((sale!.writtenOffAmount ?? 0) + amount),
          // Settled, as a return that takes the whole due off settles it: nothing is owed on it any more.
          ...(remaining > 0 ? {} : { dueKind: null, paymentStatus: "paid" as const, paidAt: params.at }),
        })
        .where(and(eq(sales._id, sale!._id), eq(sales.due, sale!.due), ne(sales.status, "voided"), eq(sales.dueKind, "credit")))
        .returning({ id: sales._id });
      if (updated.length !== 1) throw new ConflictError(`${sale!.number} was paid or changed meanwhile. Reload and try again.`);
      lines.push({ _id: newId(), saleId: sale!._id, number: sale!.number, locationId: sale!.locationId, amount });
    } else {
      const [row] = await tx.select().from(openingDues).where(eq(openingDues._id, idOf(id))).limit(1);
      const opening = row ? openingDueRecordOf(row) : null;
      if (!opening || opening.partyType !== "customer" || String(opening.partyId) !== params.customer.id) fail("This opening due is not this customer's");
      if (!canAccessLocation(params.scope, String(opening!.locationId))) fail(`${opening!.number} is at a branch you do not work at`);
      if (opening!.status !== "posted" || !(opening!.due > 0)) fail(`${opening!.number} has nothing left to write off`);
      if (amount > q(opening!.due)) fail(`${opening!.number} owes only ${opening!.due}`);
      await payOpeningDue(tx, opening!, amount, params.currency);
      lines.push({ _id: newId(), openingDueId: opening!._id, number: opening!.number, locationId: opening!.locationId, amount });
    }
  }
  if (lines.length === 0) throw new ValidationError({ dues: ["Choose what to write off"] });
  const amount = q(lines.reduce((sum, row) => sum + row.amount, 0));
  const writeOffId = params.id ?? newId();
  await insertCustomerWriteOff(tx, {
    _id: writeOffId,
    customerId: params.customer.id,
    customerName: params.customer.name,
    kind: params.kind,
    receiptId: params.receipt ? params.receipt.id : null,
    receiptNumber: params.receipt ? params.receipt.number : null,
    writtenOffAt: params.at,
    lines,
    amount,
    currency: params.currency,
    reason: params.reason,
    status: "posted",
    reversedAt: null,
    reversedBy: null,
    reversalReason: null,
    createdBy: params.by,
    ...(params.requestKey ? { requestKey: params.requestKey } : {}),
  });
  await adjustCustomerDue(params.customer.id, -amount, { tx, currency: params.currency });
  return (await readCustomerWriteOff(writeOffId, tx))!;
}

/**
 * Undoes a write-off inside the caller's transaction: claims it (once), puts
 * every line back on its due and the amount back on the customer's due cache.
 * Null when it was undone already. A sale a return took goods back from after
 * the write-off is not reopened (the return paid out what was no longer owed).
 */
export async function undoWriteOffInSession(
  tx: Tx,
  id: string,
  stamp: { at: Date; by: ReceiptActorRecord; reason: string; scope?: LocationScope },
): Promise<CustomerWriteOffRecord | null> {
  const by = actorColumns(stamp.by);
  const claimedRows = await tx
    .update(customerWriteOffs)
    .set({ status: "reversed", reversedAt: stamp.at, reversedByUserId: by.userId, reversedByName: by.name, reversalReason: stamp.reason })
    .where(and(eq(customerWriteOffs._id, idOf(id)), eq(customerWriteOffs.status, "posted")))
    .returning({ id: customerWriteOffs._id });
  if (claimedRows.length === 0) return null;
  const claimed = (await readCustomerWriteOff(id, tx))!;
  if (stamp.scope && !reachable(claimed, stamp.scope)) throw new AuthorizationError("This write-off took off dues at branches you do not work at");
  const q = (value: number) => quantizeToCurrency(value, claimed.currency);
  for (const row of claimed.lines) {
    if (row.openingDueId) {
      await restoreOpeningDue(tx, row.openingDueId, row.amount, claimed.currency);
      continue;
    }
    const [sale] = await tx
      .select({ _id: sales._id, number: sales.number, status: sales.status, due: sales.due, paidAmount: sales.paidAmount, writtenOffAmount: sales.writtenOffAmount })
      .from(sales)
      .where(eq(sales._id, idOf(row.saleId)))
      .limit(1);
    if (!sale) throw new ConflictError("A sale this write-off took off is missing");
    if (sale.status === "voided") throw new ConflictError(`${sale.number} was voided since`);
    const [returned] = await tx
      .select({ id: saleReturns._id })
      .from(saleReturns)
      .where(and(eq(saleReturns.saleId, sale._id), gt(saleReturns.returnedAt, claimed.writtenOffAt)))
      .limit(1);
    if (returned) throw new ConflictError(`Goods of ${sale.number} were returned after the write-off: it cannot be put back on what they owe`);
    const writtenOff = q((sale.writtenOffAmount ?? 0) - row.amount);
    if (writtenOff < 0) throw new ConflictError(`${sale.number} shows less written off than this write-off took off it`);
    const updated = await tx
      .update(sales)
      .set({ due: q(sale.due + row.amount), writtenOffAmount: writtenOff, dueKind: "credit", paymentStatus: sale.paidAmount > 0 ? "partially_paid" : "unpaid", paidAt: null })
      .where(and(eq(sales._id, sale._id), eq(sales.due, sale.due), ne(sales.status, "voided")))
      .returning({ id: sales._id });
    if (updated.length !== 1) throw new ConflictError(`${sale.number} was paid or changed meanwhile. Reload and try again.`);
  }
  await adjustCustomerDue(claimed.customerId, claimed.amount, { tx, currency: claimed.currency });
  return claimed;
}

// ---------------------------------------------------------------------------
// The customer's page: write off a bad debt, undo a write-off
// ---------------------------------------------------------------------------

/** Who did it, as the records keep it: their id and name. */
function actorOf(actor: { userId: string; name: string }): ReceiptActorRecord {
  return { ...(OBJECT_ID.test(actor.userId) ? { userId: idOf(actor.userId) } : {}), name: actor.name };
}

export async function writeOffCustomerDues(
  input: { customerId: string; dues: WriteOffDueInput[]; reason: string },
  actor: ReceiptActor,
  requestKey?: string,
): Promise<CustomerWriteOffView> {
  if (!hasPermission(actor.permissions, WRITE_OFF_PERMISSION)) throw new AuthorizationError("You cannot write off what customers owe");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is written off"] });
  if (requestKey) {
    const existing = await readCustomerWriteOffByRequestKey(requestKey);
    if (existing) return (await viewsOf([existing], actor))[0]!;
  }
  const [customer, ctx] = await Promise.all([OBJECT_ID.test(input.customerId) ? findCustomerForSale(input.customerId) : null, accountingContext()]);
  if (!customer) throw new ValidationError({ customerId: ["Unknown customer"] });
  const by = actorOf(actor);
  let saved: CustomerWriteOffRecord;
  try {
    saved = await withTransaction("receivables.customer_write_off", (tx) =>
      writeOffDuesInSession(tx, {
        customer: { id: customer.id, name: customer.name },
        kind: "bad_debt",
        dues: input.dues,
        reason,
        at: new Date(),
        currency: ctx.currency,
        // The write-off is booked at each due's branch: the actor works at every one of them.
        scope: actor.scope,
        by,
        requestKey,
      }),
    );
  } catch (error) {
    if (requestKey && isDuplicateKeyError(error)) {
      const winner = await readCustomerWriteOffByRequestKey(requestKey);
      if (winner) return (await viewsOf([winner], actor))[0]!;
    }
    throw error;
  }

  // accounting: customer_write_off (Dr bad_debts / Cr AR, each due at its branch)
  await postCustomerWriteOffSafely(saved._id);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "customer",
    resourceId: String(saved.customerId),
    resourceName: saved.customerName,
    changes: {
      summary: `Wrote off ${saved.amount} ${saved.currency} owed by ${saved.customerName} (${saved.lines.map((row) => row.number).join(", ")}): ${reason}`,
      after: { writeOffId: String(saved._id), kind: saved.kind, amount: saved.amount, dues: saved.lines.map((row) => row.number) },
    },
  });
  return (await viewsOf([saved], actor))[0]!;
}

export async function reverseCustomerWriteOff(id: string, input: { reason: string }, actor: ReceiptActor): Promise<CustomerWriteOffView> {
  if (!hasPermission(actor.permissions, "accounting.reverse")) throw new AuthorizationError("You cannot undo write-offs");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the write-off is undone"] });
  const current = await loadWriteOff(id, actor);
  if (current.status === "reversed") return (await viewsOf([current], actor))[0]!;
  if (!reachable(current, actor.scope)) throw new AuthorizationError("This write-off took off dues at branches you do not work at");
  const saved = await withTransaction("receivables.customer_write_off.reverse", (tx) =>
    undoWriteOffInSession(tx, current._id, { at: new Date(), by: actorOf(actor), reason, scope: actor.scope }),
  );
  if (!saved) return (await viewsOf([await loadWriteOff(id, actor)], actor))[0]!;

  // accounting: customer_write_off (undone: the mirror of its journal, dated now)
  await postCustomerWriteOffSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "customer",
    resourceId: String(saved.customerId),
    resourceName: saved.customerName,
    changes: {
      before: { writeOff: "posted" },
      after: { writeOff: "reversed", writeOffId: String(saved._id) },
      summary: `Undid the write-off of ${saved.amount} ${saved.currency} owed by ${saved.customerName}: ${reason}`,
    },
  });
  return (await viewsOf([saved], actor))[0]!;
}

/** The write-off, if the viewer may see one of the branches it touched (404 otherwise). */
async function loadWriteOff(id: string, viewer: ReceiptViewer): Promise<CustomerWriteOffRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Write-off");
  const doc = await readCustomerWriteOff(id);
  if (!doc) throw new NotFoundError("Write-off");
  if (viewer.scope.locationIds !== null && !doc.lines.some((row) => canAccessLocation(viewer.scope, String(row.locationId)))) {
    throw new NotFoundError("Write-off");
  }
  return doc;
}

/** A customer's write-offs touching the viewer's branches, newest first. */
export async function listCustomerWriteOffs(customerId: string, viewer: ReceiptViewer): Promise<CustomerWriteOffView[]> {
  if (!OBJECT_ID.test(customerId)) throw new NotFoundError("Customer");
  const ids = viewer.scope.locationIds;
  const rows = await db
    .select()
    .from(customerWriteOffs)
    .where(
      and(
        eq(customerWriteOffs.customerId, idOf(customerId)),
        ids === null
          ? undefined
          : ids.length === 0
            ? sql`false`
            : sql`exists (select 1 from ${customerWriteOffLines} where ${customerWriteOffLines.writeOffId} = ${customerWriteOffs._id} and ${inArray(customerWriteOffLines.locationId, ids.map(idOf))})`,
      ),
    )
    .orderBy(desc(customerWriteOffs.writtenOffAt), desc(customerWriteOffs._id))
    .limit(200);
  return viewsOf(await customerWriteOffsOf(rows), viewer);
}
