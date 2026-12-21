import "server-only";

import { and, asc, count, desc, eq, gt, gte, ilike, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess, canAccessLocation, canAccessRegister, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { addDays, businessDay, dayStart } from "@/lib/dates/business-time";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { idOf, inBranches, isDuplicateKeyError } from "@/lib/accounting/books-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import type { OpeningDueRecord } from "@/lib/accounting/books-records";
import { postCustomerReceiptSafely, postCustomerWriteOffSafely, postSaleSafely } from "@/lib/accounting/post-events";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { cashBranchOf, defaultMoneyAccountId, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import {
  accountLabels,
  allocationBatchOf,
  labelOf,
  type AccountLabel,
  assertVisible,
  branchCondition,
  documentInstant,
  locationNames,
  OBJECT_ID,
  requireOpenBranch,
} from "@/lib/accounting/money-docs";
import { afterResponse } from "@/lib/after-response";
import { systemAccount } from "@/lib/accounting/accounts";
import { escapeLike } from "@/lib/catalog/db-helpers";
import { adjustCustomerDue } from "@/lib/customers/customer-balances";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { customerAdvanceRefunds, customerReceiptAllocations, customerReceipts, customerWriteOffs, registers, sales } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { resolveSaleSession } from "@/lib/pos/register-session";
import { applyDuePayment, restoreDuePayment } from "@/lib/sales/collect-balance";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import {
  allocationTarget,
  autoAllocateDues,
  compareDuesForPayment,
  planDueAllocations,
  ReceiptRuleError,
  type DueAllocationInput,
  type DueAllocationPlan,
  type OpenDue,
  type OpenDueKind,
} from "@/lib/receivables/receipt-rules";
import { openOpeningDuesIn, payOpeningDue, restoreOpeningDue } from "@/lib/accounting/opening-dues";
import { undoWriteOffInSession, WRITE_OFF_PERMISSION, writeOffDuesInSession } from "@/lib/receivables/customer-write-offs";
import { sendPaymentReceivedNotice } from "@/lib/receivables/payment-received-notice";
import {
  actorColumns,
  appendAdvanceRefund,
  appendAllocations,
  customerReceiptsOf,
  customerWriteOffsOf,
  insertCustomerReceipt,
  readCustomerReceipt,
  readCustomerReceiptByRequestKey,
  type CustomerAdvanceRefundRecord,
  type CustomerReceiptAllocationRecord,
  type CustomerReceiptRecord,
  type CustomerWriteOffRecord,
  type ReceiptActorRecord,
} from "@/lib/receivables/receipt-records";

/**
 * Customer receipts (D-E19): money a customer pays toward what they owe on
 * credit sales and opening dues (carried over from the old system, G2's
 * opening-dues.ts), taken in the back office or at the till's counter dialog.
 * A deposit's balance is not a receipt's: the till collects it with the goods.
 *
 * The sequence is P1's supplier payment's (main-app's expense settlement):
 * the open dues are read and claimed inside one transaction with the
 * receipt, each sale's due is a compare-and-set on what was read (T1's
 * `applyDuePayment`), a sale is never paid by a receipt dated before it, and
 * the receipt, the sales and the customer's due cache move together. What no
 * due takes stays an advance (`customer_advances`), applied to a later sale
 * with `applyCustomerAdvance`.
 *
 * A receipt is never edited: `reverseCustomerReceipt` puts every allocation
 * back on its sale and posts the mirror of its journals. A sale with a
 * receipt on it cannot be voided (the void hook in sale-hooks.ts):
 * reverse the receipt first.
 *
 * Money review gap 1: a due a receipt pays in part can have its rest written
 * off with it (a settlement discount, `writeOff`, `accounting.write_off`),
 * in the receipt's transaction (customer-write-offs.ts); reversing the
 * receipt undoes that write-off too. Gap 2: an advance no sale will take can
 * be paid back to the customer (`refundCustomerAdvance`, `sales.receipt` and
 * `accounting.transfers`: a cashier alone does not hand cash out), out of a
 * cash or bank account; a refund is undone on its own
 * (`reverseCustomerAdvanceRefund`), and a receipt is reversed only once every
 * refund of it is undone. Gap 3: the receipt's number is taken inside its
 * transaction, so a save that fails gives it back.
 *
 * Who: `sales.receipt` takes a receipt and applies an advance;
 * `accounting.reverse` reverses one. Scope: a receipt is taken at a branch in
 * the actor's scope and pays only the dues of sales at their branches, or at
 * any branch with `sales.receipt_any_branch` (G5, `dueScope`).
 */

export interface ReceiptActor {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  audit: AuditContext;
}

export type ReceiptViewer = Omit<ReceiptActor, "audit">;

export interface CustomerReceiptView {
  id: string;
  number: string;
  customer: { id: string; name: string };
  location: { id: string; name: string };
  channel: "backoffice" | "pos";
  registerId: string | null;
  receivedAt: string;
  method: MoneyMethod;
  account: AccountLabel;
  amount: number;
  currency: string;
  reference?: string;
  note?: string;
  /** Each pays a sale (`saleId`) or an opening due (`openingDueId`); `saleNumber` is that document's number. */
  allocations: Array<{ id: string; saleId: string | null; openingDueId?: string; saleNumber: string; amount: number; at: string; batch: string; by?: string }>;
  allocatedAmount: number;
  unallocatedAmount: number;
  /** Money review gap 2: what was paid back of the advance (undone ones carry `reversedAt`). */
  refunds: CustomerAdvanceRefundView[];
  refundedAmount: number;
  /** Money review gap 1: what was written off with it (a settlement discount). */
  writeOffs: Array<{ id: string; amount: number; dues: string[]; reason: string; status: "posted" | "reversed" }>;
  status: "posted" | "reversed";
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  createdBy?: string;
  createdAt: string;
  can: { apply: boolean; reverse: boolean; refund: boolean; reverseRefund: boolean };
}

export interface CustomerAdvanceRefundView {
  id: string;
  amount: number;
  at: string;
  method: MoneyMethod;
  account: AccountLabel;
  reference?: string;
  reason: string;
  by?: string;
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
}

/** Money review gap 2: paying an advance back hands money out: the receipt's key and the money-moving key together. */
export const ADVANCE_REFUND_PERMISSIONS = ["sales.receipt", "accounting.transfers"] as const;
const canRefund = (permissions: readonly string[]) => ADVANCE_REFUND_PERMISSIONS.every((key) => hasPermission(permissions, key));
const liveRefunds = (doc: Pick<CustomerReceiptRecord, "refunds">) => (doc.refunds ?? []).filter((refund) => !refund.reversedAt);
const REFUNDED = "Part of this receipt's advance was paid back: undo that refund first";

export interface CustomerReceiptListRow {
  id: string;
  number: string;
  customer: { id: string; name: string };
  location: { id: string; name: string };
  receivedAt: string;
  method: MoneyMethod;
  amount: number;
  allocatedAmount: number;
  unallocatedAmount: number;
  currency: string;
  reference?: string;
  status: "posted" | "reversed";
  sales: number;
  /** The money account it went into (Money review, C2 item 5: the list's export names it). */
  account: { id: string; code: string; name: string };
}

/** A due a receipt can pay: a credit sale's, or an opening due carried over from the old system. */
export interface OpenDueRow {
  kind: OpenDueKind;
  /** The sale's or the opening due's id. */
  id: string;
  number: string;
  /** When it was sold (an opening due: the start of its day). */
  soldAt: string;
  location: { id: string; name: string };
  total: number;
  due: number;
}

/** A deposit sale's balance: shown, not paid by a receipt (it is collected at the till, with the goods). */
export interface DepositDueRow {
  saleId: string;
  number: string;
  soldAt: string;
  location: { id: string; name: string };
  total: number;
  due: number;
}

function viewWith(
  doc: CustomerReceiptRecord,
  viewer: ReceiptViewer,
  names: Map<string, string>,
  accounts: Map<string, Omit<AccountLabel, "id">>,
  writeOffs: CustomerWriteOffRecord[] = [],
): CustomerReceiptView {
  const posted = doc.status === "posted";
  // The money goes out of an account at the receipt's branch, or the account's own: the viewer works there.
  const atBranch = viewer.scope.locationIds === null || viewer.scope.locationIds.includes(String(doc.locationId));
  return {
    id: String(doc._id),
    number: doc.number,
    customer: { id: String(doc.customerId), name: doc.customerName },
    location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
    channel: doc.channel,
    registerId: doc.registerId ? String(doc.registerId) : null,
    receivedAt: doc.receivedAt.toISOString(),
    method: doc.method,
    account: labelOf(accounts, doc.accountId),
    amount: doc.amount,
    currency: doc.currency,
    ...(doc.reference ? { reference: doc.reference } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    allocations: (doc.allocations ?? []).map((row) => ({
      id: String(row._id),
      saleId: row.saleId ? String(row.saleId) : null,
      ...(row.openingDueId ? { openingDueId: String(row.openingDueId) } : {}),
      saleNumber: row.saleNumber,
      amount: row.amount,
      at: row.at.toISOString(),
      batch: row.batch,
      ...(row.by?.name ? { by: row.by.name } : {}),
    })),
    allocatedAmount: doc.allocatedAmount ?? 0,
    unallocatedAmount: doc.unallocatedAmount ?? 0,
    refunds: (doc.refunds ?? []).map((refund) => refundView(refund, accounts)),
    refundedAmount: doc.refundedAmount ?? 0,
    writeOffs: writeOffs.map((row) => ({
      id: String(row._id),
      amount: row.amount,
      dues: row.lines.map((line) => line.number),
      reason: row.reason,
      status: row.status,
    })),
    status: doc.status,
    ...(doc.reversedAt ? { reversedAt: doc.reversedAt.toISOString() } : {}),
    ...(doc.reversedBy?.name ? { reversedBy: doc.reversedBy.name } : {}),
    ...(doc.reversalReason ? { reversalReason: doc.reversalReason } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    createdAt: doc.createdAt.toISOString(),
    can: {
      apply: posted && (doc.unallocatedAmount ?? 0) > 0 && hasPermission(viewer.permissions, "sales.receipt"),
      reverse: posted && liveRefunds(doc).length === 0 && hasPermission(viewer.permissions, "accounting.reverse") && reachable(doc, viewer.scope),
      refund: posted && (doc.unallocatedAmount ?? 0) > 0 && canRefund(viewer.permissions) && atBranch,
      reverseRefund: posted && liveRefunds(doc).length > 0 && hasPermission(viewer.permissions, "accounting.reverse") && atBranch,
    },
  };
}

function refundView(refund: CustomerAdvanceRefundRecord, accounts: Map<string, Omit<AccountLabel, "id">>): CustomerAdvanceRefundView {
  return {
    id: String(refund._id),
    amount: refund.amount,
    at: refund.at.toISOString(),
    method: refund.method,
    account: labelOf(accounts, refund.accountId),
    ...(refund.reference ? { reference: refund.reference } : {}),
    reason: refund.reason,
    ...(refund.by?.name ? { by: refund.by.name } : {}),
    ...(refund.reversedAt ? { reversedAt: refund.reversedAt.toISOString() } : {}),
    ...(refund.reversedBy?.name ? { reversedBy: refund.reversedBy.name } : {}),
    ...(refund.reversalReason ? { reversalReason: refund.reversalReason } : {}),
  };
}

/** Every branch the receipt touches is the viewer's (its own and its sales'). */
function reachable(doc: Pick<CustomerReceiptRecord, "locationId" | "allocations">, scope: LocationScope): boolean {
  if (scope.locationIds === null) return true;
  return [doc.locationId, ...doc.allocations.map((row) => row.locationId)].every((id) => canAccessLocation(scope, String(id)));
}

/** The write-offs given with a receipt (a settlement discount), in the order they were made. */
async function writeOffsOfReceipt(receiptId: string, executor: Executor = db): Promise<CustomerWriteOffRecord[]> {
  const rows = await executor.select().from(customerWriteOffs).where(eq(customerWriteOffs.receiptId, receiptId)).orderBy(asc(customerWriteOffs.createdAt));
  return customerWriteOffsOf(rows, executor);
}

async function viewReceipt(doc: CustomerReceiptRecord, viewer: ReceiptViewer): Promise<CustomerReceiptView> {
  const [names, accounts, writeOffs] = await Promise.all([
    locationNames([doc.locationId]),
    accountLabels([doc.accountId, ...(doc.refunds ?? []).map((refund) => refund.accountId)]),
    writeOffsOfReceipt(doc._id),
  ]);
  return viewWith(doc, viewer, names, accounts, writeOffs);
}

/** The receipt, if the viewer may see the branch it was taken at (404 otherwise). */
export async function loadCustomerReceipt(id: string, viewer: ReceiptViewer): Promise<CustomerReceiptRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Receipt");
  const doc = await readCustomerReceipt(id);
  if (!doc) throw new NotFoundError("Receipt");
  assertVisible(viewer.scope, doc.locationId, "Receipt");
  return doc;
}

function asRuleError(error: unknown): unknown {
  return error instanceof ReceiptRuleError ? new ValidationError({ [error.field]: [error.message] }) : error;
}

/** A due a receipt can pay, whichever document it is. */
type DueRecord =
  | { kind: "sale"; id: string; number: string; locationId: string; soldAt: Date; due: number; total: number; customerId: string }
  | { kind: "opening_due"; id: string; number: string; locationId: string; soldAt: Date; due: number; total: number; customerId: string; opening: OpeningDueRecord };

function openDueOf(record: DueRecord): OpenDue {
  return { id: record.id, kind: record.kind, customerId: record.customerId, due: record.due, soldAt: record.soldAt, number: record.number };
}

/**
 * G5 (branch scope audit): the branches whose dues a receipt may pay. The
 * actor's own, or every branch with `sales.receipt_any_branch`: a customer
 * who bought on credit at the mall pays at Main. The receipt itself is still
 * taken at a branch the actor works at, so the money lands in that branch's
 * drawer or account (whoever counts it answers for it), while each due it
 * pays comes off the AR of the sale's own branch (`customerReceiptJournals`
 * tags each allocation with its sale's branch).
 */
export function dueScope(actor: Pick<ReceiptViewer, "scope" | "permissions">): LocationScope {
  return hasPermission(actor.permissions, "sales.receipt_any_branch") ? { locationIds: null, registerIds: null } : actor.scope;
}

/**
 * A customer's dues a receipt can pay, at the branches the scope reaches, as
 * this transaction sees them: credit sales still owed (a deposit's balance is
 * the till's, with the goods) and opening dues carried over.
 */
async function openDuesIn(tx: Tx | null, customerId: string, scope: LocationScope): Promise<DueRecord[]> {
  const executor: Executor = tx ?? db;
  // One after the other: a transaction's client takes one query at a time.
  const saleRows = await executor
    .select({ _id: sales._id, number: sales.number, customerId: sales.customerId, locationId: sales.locationId, soldAt: sales.soldAt, total: sales.total, due: sales.due })
    .from(sales)
    .where(and(eq(sales.customerId, idOf(customerId)), ne(sales.status, "voided"), eq(sales.dueKind, "credit"), gt(sales.due, 0), inBranches(scope, sales.locationId)));
  const openings = await openOpeningDuesIn(tx, "customer", customerId, scope);
  return [
    ...saleRows.map((sale): DueRecord => ({
      kind: "sale",
      id: sale._id,
      number: sale.number,
      locationId: sale.locationId,
      soldAt: new Date(sale.soldAt),
      due: sale.due,
      total: sale.total,
      customerId: String(sale.customerId),
    })),
    ...openings.map((opening): DueRecord => ({
      kind: "opening_due",
      id: String(opening._id),
      number: opening.number,
      locationId: opening.locationId,
      soldAt: new Date(opening.date),
      due: opening.due,
      total: opening.amount,
      customerId: String(opening.partyId),
      opening,
    })),
  ];
}

function planFor(params: {
  available: number;
  customerId: string;
  dues: readonly DueRecord[];
  allocations?: readonly DueAllocationInput[];
  autoAllocate?: boolean;
  currency: string;
}): DueAllocationPlan {
  const dues = params.dues.map(openDueOf);
  try {
    return params.autoAllocate
      ? autoAllocateDues({ available: params.available, dues, currency: params.currency })
      : planDueAllocations({ available: params.available, customerId: params.customerId, dues, allocations: params.allocations ?? [], currency: params.currency });
  } catch (error) {
    throw asRuleError(error);
  }
}

/** Pays each due its allocation: a sale through T1's compare-and-set on the due it read, an opening due likewise. */
async function payDues(
  tx: Tx,
  dues: readonly DueRecord[],
  plan: DueAllocationPlan,
  stamp: { at: Date; batch: string; by: ReceiptActorRecord; currency: string },
): Promise<CustomerReceiptAllocationRecord[]> {
  const byId = new Map(dues.map((due) => [due.id, due]));
  const rows: CustomerReceiptAllocationRecord[] = [];
  for (const allocation of plan.allocations) {
    const record = byId.get(allocationTarget(allocation))!;
    if (record.kind === "sale") {
      try {
        await applyDuePayment(record.id, allocation.amount, { tx, currency: stamp.currency, now: stamp.at });
      } catch (error) {
        if (error instanceof ValidationError) throw new ConflictError(`${record.number} was paid or changed meanwhile. Reload and try again.`);
        throw error;
      }
    } else {
      await payOpeningDue(tx, record.opening, allocation.amount, stamp.currency);
    }
    rows.push({
      _id: newId(),
      ...(record.kind === "sale" ? { saleId: record.id } : { openingDueId: record.opening._id }),
      saleNumber: record.number,
      locationId: record.locationId,
      amount: allocation.amount,
      at: stamp.at,
      batch: stamp.batch,
      by: stamp.by,
    });
  }
  return rows;
}

/** The business day a due belongs to: the sale's, or the opening due's own. */
const dayOfDue = (record: DueRecord, timezone: string) => (record.kind === "sale" ? businessDay(new Date(record.soldAt), timezone) : record.opening.day);

/** Who did it, as the receipt keeps it: their id (when it is one) and name. */
function actorOf(actor: { userId: string; name: string }): ReceiptActorRecord {
  return { ...(OBJECT_ID.test(actor.userId) ? { userId: idOf(actor.userId) } : {}), name: actor.name };
}

/** `allocation_keys` with one more (a later application or refund of the advance). */
const withKey = (key: string | undefined) => (key ? { allocationKeys: sql`array_append(${customerReceipts.allocationKeys}, ${key})` } : {});

// ---------------------------------------------------------------------------
// Take a receipt
// ---------------------------------------------------------------------------

export interface RecordCustomerReceiptInput {
  customerId: string;
  locationId: string;
  method: MoneyMethod;
  /** A cash or bank account; none = where this method's money lands at the branch (Settings → Accounting). */
  accountId?: string | null;
  amount: number;
  /** The business day it was received (back office); none = now. */
  day?: string | null;
  reference?: string | null;
  note?: string | null;
  allocations?: DueAllocationInput[];
  /** Oldest dues first; what is left is an advance. */
  autoAllocate?: boolean;
  /** At the till: its register, and the open session the money goes into the drawer of. */
  till?: { registerId: string; registerSessionId?: string | null; registerSessionKey?: string | null } | null;
  /**
   * Money review gap 1: dues this receipt pays in part whose rest is written
   * off with it (a settlement discount, `accounting.write_off`), and why.
   */
  writeOff?: { dues: Array<{ saleId?: string; openingDueId?: string }>; reason: string } | null;
  /** `<userId>:<Idempotency-Key>`: the same request records once. */
  requestKey?: string;
}

/**
 * The sales a receipt paid or gave back, posted again: loyalty points follow
 * a credit sale's money (owner, 2026-10-19), and the sale event posts those
 * rows (keyed by the row, so a sale already posted posts nothing twice).
 */
async function postReceiptSales(receipt: Pick<CustomerReceiptRecord, "allocations">): Promise<void> {
  const saleIds = new Set(receipt.allocations.filter((allocation) => allocation.saleId).map((allocation) => String(allocation.saleId)));
  for (const saleId of saleIds) await postSaleSafely(saleId);
}

export async function recordCustomerReceipt(input: RecordCustomerReceiptInput, actor: ReceiptActor): Promise<CustomerReceiptView> {
  if (!hasPermission(actor.permissions, "sales.receipt")) throw new AuthorizationError("You cannot take payments against dues");
  try {
    assertLocationAccess(actor.scope, input.locationId);
  } catch {
    throw new AuthorizationError("You can only take a payment at a branch you work at");
  }
  if (input.requestKey) {
    const existing = await readCustomerReceiptByRequestKey(input.requestKey);
    if (existing) return viewReceipt(existing, actor);
  }
  const [customer, , ctx, settings] = await Promise.all([
    OBJECT_ID.test(input.customerId) ? findCustomerForSale(input.customerId) : null,
    requireOpenBranch(input.locationId),
    accountingContext(),
    getSettingsLean(),
  ]);
  if (!customer) throw new ValidationError({ customerId: ["Unknown customer"] });
  const amount = quantizeToCurrency(Number(input.amount), ctx.currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["A receipt receives something"] });

  // At the till: the register is the actor's and stands at this branch; a drawer receipt joins its open session.
  let registerId: string | null = null;
  let registerSessionId: string | null = null;
  if (input.till) {
    // The drawer is the till's: only someone who works the till puts money in it (RV-REL-B L11), and the money
    // lands where the drawer's count expects it — the method's account at the branch, never one picked by hand,
    // or the drawer would count cash the books put in the bank (RV-REL-C L1).
    if (!hasPermission(actor.permissions, "pos.access")) throw new AuthorizationError("You do not work at the POS");
    if (input.accountId) throw new ValidationError({ accountId: ["A payment at the POS goes where the drawer counts it"] });
    const [register] = OBJECT_ID.test(input.till.registerId)
      ? await db.select({ _id: registers._id, locationId: registers.locationId }).from(registers).where(eq(registers._id, idOf(input.till.registerId))).limit(1)
      : [];
    if (!register || String(register.locationId) !== input.locationId) throw new ValidationError({ registerId: ["This register is not at this branch"] });
    if (!canAccessRegister(actor.scope, input.till.registerId)) throw new AuthorizationError("You do not work at this register");
    registerId = register._id;
    registerSessionId = await resolveSaleSession({
      registerId: input.till.registerId,
      registerSessionId: input.till.registerSessionId,
      registerSessionKey: input.till.registerSessionKey,
      required: normalizePosSettings(settings.pos).requireOpenRegister,
      isReplay: false,
    });
  }
  if (input.day && input.till) throw new ValidationError({ day: ["A payment at the POS is taken now"] });
  const settlement = input.writeOff?.dues?.length ? input.writeOff : null;
  const settlementReason = String(settlement?.reason ?? "").trim().slice(0, 500);
  if (settlement) {
    if (!hasPermission(actor.permissions, WRITE_OFF_PERMISSION)) throw new AuthorizationError("You cannot write off what customers owe");
    if (input.till) throw new ValidationError({ writeOff: ["A due is written off in the back office"] });
    if (!settlementReason) throw new ValidationError({ "writeOff.reason": ["Say why the rest is written off"] });
  }
  const { date: receivedAt, day } = documentInstant(input.day, ctx.timezone);
  const account = input.accountId
    ? await requireMoneyAccount(input.accountId, { scope: actor.scope })
    : await requireMoneyAccount(await defaultMoneyAccountId(input.method, input.locationId), { scope: actor.scope });
  // A branch's cash sits at its own branch on the journal, wherever the money was taken (G1).
  const accountLocationId = await cashBranchOf(account);
  const receiptId = newId();
  const writeOffId = newId();
  const by = actorOf(actor);
  // What the settlement wrote off, read after the commit (the transaction may run more than once).
  const settled: { writeOff: CustomerWriteOffRecord | null } = { writeOff: null };

  let saved: CustomerReceiptRecord;
  try {
    saved = await withTransaction("receivables.customer_receipt", async (tx) => {
      settled.writeOff = null;
      // Money review gap 3: the number is taken in this transaction (as gift card R12's), so a save that fails or
      // is retried gives it back instead of leaving a gap in the RCT sequence.
      const number = await nextDocumentNumberFor("receipt", { seedFrom: { column: customerReceipts.number }, locationId: input.locationId, settings, tx });
      const open = await openDuesIn(tx, customer.id, dueScope(actor));
      // A due is never paid by a receipt dated before it: an automatic allocation passes over a later one.
      const dues = input.autoAllocate ? open.filter((due) => dayOfDue(due, ctx.timezone) <= day) : open;
      const plan = planFor({ available: amount, customerId: customer.id, dues, allocations: input.allocations, autoAllocate: input.autoAllocate, currency: ctx.currency });
      const byId = new Map(dues.map((due) => [due.id, due]));
      plan.allocations.forEach((allocation, index) => {
        const due = byId.get(allocationTarget(allocation))!;
        if (dayOfDue(due, ctx.timezone) > day) {
          throw new ValidationError(
            due.kind === "sale"
              ? { [`allocations.${index}.saleId`]: [`${due.number} was sold after this payment; a sale cannot be paid before it was made`] }
              : { [`allocations.${index}.openingDueId`]: [`${due.number} is dated after this payment; it cannot be paid before its day`] },
          );
        }
      });
      const allocations = await payDues(tx, dues, plan, { at: receivedAt, batch: "receipt", by, currency: ctx.currency });
      await insertCustomerReceipt(tx, {
        _id: receiptId,
        number,
        customerId: customer.id,
        customerName: customer.name,
        locationId: idOf(input.locationId),
        channel: input.till ? "pos" : "backoffice",
        registerId,
        registerSessionId,
        receivedAt,
        method: input.method,
        accountId: String(account._id),
        ...(accountLocationId ? { accountLocationId: idOf(accountLocationId) } : {}),
        amount,
        currency: ctx.currency,
        ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        allocations,
        allocatedAmount: plan.allocated,
        unallocatedAmount: plan.unallocated,
        allocationKeys: [],
        refunds: [],
        refundedAmount: 0,
        status: "posted",
        reversedAt: null,
        reversedBy: null,
        reversalReason: null,
        createdBy: by,
        ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      });
      if (plan.allocated > 0) await adjustCustomerDue(customer.id, -plan.allocated, { tx, currency: ctx.currency });
      if (settlement) {
        // Money review gap 1: what each settled due still owes after this receipt is written off with it.
        const paid = new Map(plan.allocations.map((allocation) => [allocationTarget(allocation), allocation.amount]));
        const rests = settlement.dues.map((ref, index) => {
          const dueId = ref.saleId ?? ref.openingDueId ?? "";
          const field = `writeOff.dues.${index}.${ref.saleId ? "saleId" : "openingDueId"}`;
          const due = byId.get(dueId);
          if (!due || !((paid.get(dueId) ?? 0) > 0)) throw new ValidationError({ [field]: ["Only a due this receipt pays can have its rest written off"] });
          const rest = quantizeToCurrency(due.due - paid.get(dueId)!, ctx.currency);
          if (!(rest > 0)) throw new ValidationError({ [field]: [`This receipt pays all of ${due.number}: nothing is left to write off`] });
          return due.kind === "sale" ? { saleId: dueId, amount: rest } : { openingDueId: dueId, amount: rest };
        });
        settled.writeOff = await writeOffDuesInSession(tx, {
          id: writeOffId,
          customer: { id: customer.id, name: customer.name },
          kind: "settlement",
          dues: rests,
          reason: settlementReason,
          at: receivedAt,
          currency: ctx.currency,
          // Booked at each due's branch: the person writing it off works at every one of them.
          scope: actor.scope,
          by,
          receipt: { id: receiptId, number },
        });
      }
      return (await readCustomerReceipt(receiptId, tx))!;
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKeyError(error)) {
      const winner = await readCustomerReceiptByRequestKey(input.requestKey);
      if (winner) return viewReceipt(winner, actor);
    }
    throw error;
  }

  // accounting: customer_receipt (Dr the account, Cr AR per sale, Cr customer_advances for the rest)
  await postCustomerReceiptSafely(saved._id);
  // accounting: customer_write_off (the settlement's rest: Dr bad_debts / Cr AR, each due at its branch)
  const writeOff = settled.writeOff as CustomerWriteOffRecord | null;
  if (writeOff) await postCustomerWriteOffSafely(writeOff._id);
  await postReceiptSales(saved);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "customerReceipt",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `Received ${saved.amount} ${saved.currency} from ${saved.customerName} (${saved.number})${saved.unallocatedAmount > 0 ? `, ${saved.unallocatedAmount} as an advance` : ""}${
        writeOff ? `; ${writeOff.amount} written off (${writeOff.lines.map((row) => row.number).join(", ")}): ${writeOff.reason}` : ""
      }`,
      after: {
        amount: saved.amount,
        method: saved.method,
        allocated: saved.allocatedAmount,
        unallocated: saved.unallocatedAmount,
        dues: saved.allocations.map((row) => row.saleNumber),
        ...(writeOff ? { writtenOff: writeOff.amount, writeOffId: String(writeOff._id) } : {}),
      },
    },
  });
  // P14: the customer's "payment received", if the business sends it; after the response, never failing the receipt.
  afterResponse(() => sendPaymentReceivedNotice(saved));
  return viewReceipt(saved, actor);
}

// ---------------------------------------------------------------------------
// Apply what a receipt left as an advance
// ---------------------------------------------------------------------------

/**
 * Applies a receipt's advance to the customer's open dues. No money moves;
 * the sales' dues and the customer's due cache come down (Dr customer
 * advances / Cr AR in the books). The caller's key makes a retry change nothing.
 */
export async function applyCustomerAdvance(
  id: string,
  input: { allocations?: DueAllocationInput[]; autoAllocate?: boolean },
  actor: ReceiptActor,
  requestKey?: string,
): Promise<CustomerReceiptView> {
  if (!hasPermission(actor.permissions, "sales.receipt")) throw new AuthorizationError("You cannot take payments against dues");
  const current = await loadCustomerReceipt(id, actor);
  const key = requestKey?.trim() ? `${actor.userId}:${requestKey.trim()}`.slice(0, 200) : undefined;
  if (key && (current.allocationKeys ?? []).includes(key)) return viewReceipt(current, actor);
  if (current.status !== "posted") throw new ConflictError("This receipt was reversed");
  if (!((current.unallocatedAmount ?? 0) > 0)) throw new ValidationError({ allocations: ["Everything on this receipt is applied already"] });
  const ctx = await accountingContext();
  const now = new Date();
  const batch = key ? allocationBatchOf(key) : newId();

  const saved = await withTransaction("receivables.customer_receipt.apply", async (tx) => {
    const receipt = await readCustomerReceipt(current._id, tx);
    if (!receipt) throw new NotFoundError("Receipt");
    if (key && (receipt.allocationKeys ?? []).includes(key)) return receipt;
    if (receipt.status !== "posted") throw new ConflictError("This receipt was reversed");
    const dues = await openDuesIn(tx, String(receipt.customerId), dueScope(actor));
    const plan = planFor({ available: receipt.unallocatedAmount, customerId: String(receipt.customerId), dues, allocations: input.allocations, autoAllocate: input.autoAllocate, currency: receipt.currency });
    if (plan.allocations.length === 0) throw new ValidationError({ allocations: ["Choose at least one sale to apply it to"] });
    const allocations = await payDues(tx, dues, plan, { at: now, batch, by: actorOf(actor), currency: receipt.currency });
    const allocatedAmount = quantizeToCurrency((receipt.allocatedAmount ?? 0) + plan.allocated, receipt.currency);
    const moved = await tx
      .update(customerReceipts)
      .set({
        allocatedAmount,
        // What was paid back of the advance is not with the customer any more (Money review gap 2).
        unallocatedAmount: quantizeToCurrency(receipt.amount - allocatedAmount - (receipt.refundedAmount ?? 0), receipt.currency),
        ...withKey(key),
      })
      .where(and(eq(customerReceipts._id, receipt._id), eq(customerReceipts.status, "posted"), eq(customerReceipts.unallocatedAmount, receipt.unallocatedAmount)))
      .returning({ id: customerReceipts._id });
    if (moved.length !== 1) throw new ConflictError("This receipt was applied by someone else meanwhile. Reload it and try again.");
    await appendAllocations(tx, receipt._id, allocations);
    await adjustCustomerDue(receipt.customerId, -plan.allocated, { tx, currency: ctx.currency });
    return (await readCustomerReceipt(receipt._id, tx))!;
  });

  // accounting: customer_receipt (advance applied: Dr customer_advances / Cr AR, keyed by the batch)
  await postCustomerReceiptSafely(saved._id);
  await postReceiptSales(saved);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "customerReceipt",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: { summary: `Applied the advance of ${saved.number} to sales`, after: { allocated: saved.allocatedAmount, unallocated: saved.unallocatedAmount } },
  });
  return viewReceipt(saved, actor);
}

// ---------------------------------------------------------------------------
// Pay an advance back (Money review gap 2)
// ---------------------------------------------------------------------------

export interface RefundCustomerAdvanceInput {
  amount: number;
  /** The business day the money left; none = now. */
  day?: string | null;
  method: MoneyMethod;
  /** The cash or bank account it leaves; none = where this method's money lands at the receipt's branch. */
  accountId?: string | null;
  reference?: string | null;
  reason: string;
  /** Out of a cash account the books say is short: pay it anyway (`accounting.journal`, cash-guard.ts). */
  allowOverdraw?: boolean;
}

/**
 * Pays part or all of a receipt's advance back to the customer, out of a cash
 * or bank account: the advance comes down, nothing they owe moves, and the
 * books get Dr customer advances / Cr that account (a branch's cash at its
 * own branch, `cashBranchOf`). A cash account gives only what the books say
 * it holds (`checkCashCovers`). The caller's key makes a retry change nothing.
 */
export async function refundCustomerAdvance(
  id: string,
  input: RefundCustomerAdvanceInput,
  actor: ReceiptActor,
  requestKey?: string,
): Promise<CustomerReceiptView> {
  if (!canRefund(actor.permissions)) throw new AuthorizationError("You cannot pay advances back to customers");
  const current = await loadCustomerReceipt(id, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("You can only pay money out at a branch you work at");
  }
  const key = requestKey?.trim() ? `${actor.userId}:${requestKey.trim()}`.slice(0, 200) : undefined;
  if (key && (current.allocationKeys ?? []).includes(key)) return viewReceipt(current, actor);
  if (current.status !== "posted") throw new ConflictError("This receipt was reversed");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the advance is paid back"] });
  const ctx = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, current.currency);
  const amount = q(Number(input.amount));
  if (!(amount > 0)) throw new ValidationError({ amount: ["A refund pays back something"] });
  const available = q(current.unallocatedAmount ?? 0);
  if (amount > available) {
    throw new ValidationError({ amount: [available > 0 ? `At most ${available} of the advance is left to pay back` : "Nothing of the advance is left to pay back"] });
  }
  const { date: at, day } = documentInstant(input.day, ctx.timezone);
  if (day < businessDay(current.receivedAt, ctx.timezone)) {
    throw new ValidationError({ day: ["An advance cannot be paid back before it was received"] });
  }
  const account = input.accountId
    ? await requireMoneyAccount(input.accountId, { scope: actor.scope })
    : await requireMoneyAccount(await defaultMoneyAccountId(input.method, String(current.locationId)), { scope: actor.scope });
  // A branch's cash leaves its own branch on the journal (G1), and gives only what it holds (the money audit's G2).
  const accountLocationId = await cashBranchOf(account);
  const cash = await checkCashCovers(account, amount, { permissions: actor.permissions, currency: ctx.currency, allowOverdraw: input.allowOverdraw });
  const refund: CustomerAdvanceRefundRecord = {
    _id: newId(),
    amount,
    at,
    method: input.method,
    accountId: String(account._id),
    ...(accountLocationId ? { accountLocationId: idOf(accountLocationId) } : {}),
    ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
    reason,
    by: actorOf(actor),
    ...(key ? { key } : {}),
    reversedAt: null,
    reversedBy: null,
    reversalReason: null,
  };

  const saved = await withTransaction("receivables.customer_receipt.refund", async (tx) => {
    const receipt = await readCustomerReceipt(current._id, tx);
    if (!receipt) throw new NotFoundError("Receipt");
    if (key && (receipt.allocationKeys ?? []).includes(key)) return receipt;
    if (receipt.status !== "posted") throw new ConflictError("This receipt was reversed");
    if (amount > q(receipt.unallocatedAmount ?? 0)) throw new ValidationError({ amount: [`At most ${q(receipt.unallocatedAmount ?? 0)} of the advance is left to pay back`] });
    const moved = await tx
      .update(customerReceipts)
      .set({ unallocatedAmount: q(receipt.unallocatedAmount - amount), refundedAmount: q((receipt.refundedAmount ?? 0) + amount), ...withKey(key) })
      .where(and(eq(customerReceipts._id, receipt._id), eq(customerReceipts.status, "posted"), eq(customerReceipts.unallocatedAmount, receipt.unallocatedAmount)))
      .returning({ id: customerReceipts._id });
    if (moved.length !== 1) throw new ConflictError("This receipt's advance was applied or paid back by someone else meanwhile. Reload it and try again.");
    await appendAdvanceRefund(tx, receipt._id, refund);
    return (await readCustomerReceipt(receipt._id, tx))!;
  });

  // accounting: customer_receipt (refund: Dr customer_advances / Cr the account, keyed by the refund)
  await postCustomerReceiptSafely(saved._id);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "customerReceipt",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `Paid back ${amount} ${saved.currency} of the advance on ${saved.number} to ${saved.customerName}: ${reason}${
        cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${ctx.currency}` : ""
      }`,
      after: { refunded: saved.refundedAmount, unallocated: saved.unallocatedAmount, ...(cash ? { overdrawn: cash.overdrawn } : {}) },
    },
  });
  return viewReceipt(saved, actor);
}

/**
 * Undoes one refund of an advance (recorded against the wrong receipt, the
 * money never left): its amount goes back on the advance and its journal is
 * reversed, dated now. Once; a second call answers the receipt as it is.
 */
export async function reverseCustomerAdvanceRefund(
  id: string,
  refundId: string,
  input: { reason: string },
  actor: ReceiptActor,
): Promise<CustomerReceiptView> {
  if (!hasPermission(actor.permissions, "accounting.reverse")) throw new AuthorizationError("You cannot undo refunds");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the refund is undone"] });
  const current = await loadCustomerReceipt(id, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("This refund was paid at a branch you do not work at");
  }
  const target = (current.refunds ?? []).find((refund) => String(refund._id) === refundId);
  if (!target) throw new NotFoundError("Refund");
  if (target.reversedAt) return viewReceipt(current, actor);
  if (current.status !== "posted") throw new ConflictError("This receipt was reversed");
  const now = new Date();
  const by = actorColumns(actorOf(actor));

  const saved = await withTransaction("receivables.customer_receipt.refund.reverse", async (tx) => {
    const receipt = await readCustomerReceipt(current._id, tx);
    if (!receipt) throw new NotFoundError("Receipt");
    const refund = (receipt.refunds ?? []).find((row) => String(row._id) === refundId);
    if (!refund || refund.reversedAt) return null;
    const q = (value: number) => quantizeToCurrency(value, receipt.currency);
    const moved = await tx
      .update(customerReceipts)
      .set({
        unallocatedAmount: q(receipt.unallocatedAmount + refund.amount),
        refundedAmount: Math.max(0, q((receipt.refundedAmount ?? 0) - refund.amount)),
      })
      .where(
        and(
          eq(customerReceipts._id, receipt._id),
          eq(customerReceipts.status, "posted"),
          eq(customerReceipts.unallocatedAmount, receipt.unallocatedAmount),
          sql`exists (select 1 from ${customerAdvanceRefunds} where ${customerAdvanceRefunds._id} = ${refund._id} and ${customerAdvanceRefunds.receiptId} = ${customerReceipts._id} and ${customerAdvanceRefunds.reversedAt} is null)`,
        ),
      )
      .returning({ id: customerReceipts._id });
    if (moved.length !== 1) throw new ConflictError("This receipt changed meanwhile. Reload it and try again.");
    await tx
      .update(customerAdvanceRefunds)
      .set({ reversedAt: now, reversedByUserId: by.userId, reversedByName: by.name, reversalReason: reason })
      .where(and(eq(customerAdvanceRefunds._id, refund._id), isNull(customerAdvanceRefunds.reversedAt)));
    return (await readCustomerReceipt(receipt._id, tx))!;
  });
  if (!saved) return viewReceipt(await loadCustomerReceipt(id, actor), actor);

  // accounting: customer_receipt (the refund undone: the mirror of its journal, dated now)
  await postCustomerReceiptSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "customerReceipt",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      before: { refund: "paid" },
      after: { refund: "undone", unallocated: saved.unallocatedAmount },
      summary: `Undid the refund of ${target.amount} ${saved.currency} of the advance on ${saved.number}: ${reason}`,
    },
  });
  return viewReceipt(saved, actor);
}

// ---------------------------------------------------------------------------
// Reverse a receipt
// ---------------------------------------------------------------------------

/**
 * Undoes a receipt (a bounced cheque, money taken from the wrong customer):
 * every sale it paid owes that amount again, the customer's due cache goes
 * back up, its advance is gone, and the books get the mirror of its
 * journals, dated now. Once only; a second call answers the reversed receipt.
 */
export async function reverseCustomerReceipt(
  id: string,
  input: { reason: string },
  actor: ReceiptActor,
): Promise<CustomerReceiptView> {
  if (!hasPermission(actor.permissions, "accounting.reverse")) throw new AuthorizationError("You cannot reverse receipts");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the receipt is reversed"] });
  const current = await loadCustomerReceipt(id, actor);
  if (current.status === "reversed") return viewReceipt(current, actor);
  if (!reachable(current, actor.scope)) throw new AuthorizationError("This receipt paid sales at branches you do not work at");
  // Money review gap 2: money paid back of its advance did leave; that refund is undone on its own first.
  if (liveRefunds(current).length > 0) throw new ConflictError(REFUNDED);
  const now = new Date();
  const undone: CustomerWriteOffRecord[] = [];
  const by = actorOf(actor);
  const byColumns = actorColumns(by);

  const saved = await withTransaction("receivables.customer_receipt.reverse", async (tx) => {
    undone.length = 0;
    const claimedRows = await tx
      .update(customerReceipts)
      .set({ status: "reversed", reversedAt: now, reversedByUserId: byColumns.userId, reversedByName: byColumns.name, reversalReason: reason, unallocatedAmount: 0 })
      .where(
        and(
          eq(customerReceipts._id, current._id),
          eq(customerReceipts.status, "posted"),
          // A refund landing meanwhile keeps the receipt as it is.
          sql`not exists (select 1 from ${customerAdvanceRefunds} where ${customerAdvanceRefunds.receiptId} = ${customerReceipts._id} and ${customerAdvanceRefunds.reversedAt} is null)`,
        ),
      )
      .returning({ id: customerReceipts._id });
    if (claimedRows.length === 0) return null;
    const claimed = (await readCustomerReceipt(current._id, tx))!;
    // Checked again on what is reversed: an advance applied since the first read may sit at another branch.
    if (!reachable(claimed, actor.scope)) throw new AuthorizationError("This receipt paid sales at branches you do not work at");
    // Money review gap 1: a settlement discount was given for this payment; with the payment gone, so is it.
    // Undone first: it took the rest off after the receipt's part, so it goes back on before that part does.
    const settlements = await tx
      .select({ _id: customerWriteOffs._id })
      .from(customerWriteOffs)
      .where(and(eq(customerWriteOffs.receiptId, claimed._id), eq(customerWriteOffs.status, "posted")));
    for (const row of settlements) {
      const reversed = await undoWriteOffInSession(tx, row._id, { at: now, by, reason: `Receipt ${claimed.number} reversed: ${reason}`, scope: actor.scope });
      if (reversed) undone.push(reversed);
    }
    for (const allocation of claimed.allocations) {
      if (allocation.openingDueId) await restoreOpeningDue(tx, allocation.openingDueId, allocation.amount, claimed.currency);
      else await restoreDuePayment(allocation.saleId!, allocation.amount, { tx, currency: claimed.currency });
    }
    if (claimed.allocatedAmount > 0) {
      await adjustCustomerDue(claimed.customerId, claimed.allocatedAmount, { tx, currency: claimed.currency });
    }
    return claimed;
  });
  if (!saved) {
    // Reversed by someone else meanwhile (the answer), or refunded meanwhile (a refusal).
    const fresh = await loadCustomerReceipt(id, actor);
    if (fresh.status !== "reversed" && liveRefunds(fresh).length > 0) throw new ConflictError(REFUNDED);
    return viewReceipt(fresh, actor);
  }

  // accounting: customer_receipt (reversed: the mirror of every journal it posted, dated now)
  await postCustomerReceiptSafely(saved._id);
  // accounting: customer_write_off (its settlement undone with it: the mirror, dated now)
  for (const row of undone) await postCustomerWriteOffSafely(row._id);
  await postReceiptSales(saved);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "customerReceipt",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      before: { status: "posted" },
      after: { status: "reversed" },
      summary: `Reversed ${saved.number} (${saved.amount} ${saved.currency} from ${saved.customerName}): ${reason}`,
    },
  });
  return viewReceipt(saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getCustomerReceipt(id: string, viewer: ReceiptViewer): Promise<CustomerReceiptView> {
  return viewReceipt(await loadCustomerReceipt(id, viewer), viewer);
}

export interface CustomerReceiptListQuery {
  page: number;
  limit: number;
  search?: string;
  customerId?: string;
  location?: string;
  status?: "posted" | "reversed";
  advance?: boolean;
  /** The list's date filter (a picked range or a named period), on the business's calendar (C2 item 5). */
  date?: string;
  now?: Date;
  /** A clicked column header. */
  sortBy?: "number" | "receivedAt" | "customer" | "amount";
  sortOrder?: "asc" | "desc";
}

export async function listCustomerReceipts(query: CustomerReceiptListQuery, viewer: ReceiptViewer): Promise<ListResult<CustomerReceiptListRow>> {
  const conditions: Array<SQL | undefined> = [branchCondition(viewer.scope, query.location, customerReceipts.locationId)];
  if (query.customerId && OBJECT_ID.test(query.customerId)) conditions.push(eq(customerReceipts.customerId, idOf(query.customerId)));
  if (query.status) conditions.push(eq(customerReceipts.status, query.status));
  if (query.advance) conditions.push(gt(customerReceipts.unallocatedAmount, 0));
  if (query.date) {
    const { timezone } = await accountingContext();
    const days = businessDaysOf(query.date, query.now ?? new Date(), timezone);
    if (days) {
      conditions.push(gte(customerReceipts.receivedAt, dayStart(days.from, timezone)), lt(customerReceipts.receivedAt, dayStart(addDays(days.to, 1), timezone)));
    }
  }
  if (query.search) {
    const pattern = `%${escapeLike(query.search)}%`;
    conditions.push(
      or(
        ilike(customerReceipts.number, pattern),
        ilike(customerReceipts.customerName, pattern),
        ilike(customerReceipts.reference, pattern),
        sql`exists (select 1 from ${customerReceiptAllocations} where ${customerReceiptAllocations.receiptId} = ${customerReceipts._id} and ${customerReceiptAllocations.saleNumber} ilike ${pattern})`,
      ),
    );
  }
  const where = and(...conditions);
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(customerReceipts)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          {
            number: naturalSortKey(customerReceipts.number),
            receivedAt: customerReceipts.receivedAt,
            customer: naturalSortKey(customerReceipts.customerName),
            amount: customerReceipts.amount,
          },
          [desc(customerReceipts.receivedAt), desc(customerReceipts._id)],
        ),
      )
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ total: count() }).from(customerReceipts).where(where),
  ]);
  const docs = await customerReceiptsOf(rows);
  const [names, accounts] = await Promise.all([locationNames(docs.map((doc) => doc.locationId)), accountLabels(docs.map((doc) => doc.accountId))]);
  return listResult(
    docs.map((doc) => ({
      id: String(doc._id),
      number: doc.number,
      customer: { id: String(doc.customerId), name: doc.customerName },
      location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
      receivedAt: doc.receivedAt.toISOString(),
      method: doc.method,
      amount: doc.amount,
      allocatedAmount: doc.allocatedAmount ?? 0,
      unallocatedAmount: doc.unallocatedAmount ?? 0,
      currency: doc.currency,
      ...(doc.reference ? { reference: doc.reference } : {}),
      status: doc.status,
      sales: new Set((doc.allocations ?? []).map((row) => String(row.saleId ?? row.openingDueId))).size,
      account: (({ id, code, name }) => ({ id, code, name }))(labelOf(accounts, doc.accountId)),
    })),
    query.page,
    query.limit,
    counted?.total ?? 0,
  );
}

/**
 * What a customer owes that the viewer may collect (the receipt form's and
 * the till's list), oldest first: credit sales and opening dues a receipt
 * pays, their advance, and — shown, not payable here — deposit balances,
 * which are collected at the till when the goods are handed over (owner,
 * 2026-10-13: deposits stay T1's `collectBalance`).
 */
export async function openCustomerDues(
  customerId: string,
  viewer: ReceiptViewer,
): Promise<{ currency: string; dues: OpenDueRow[]; deposits: DepositDueRow[]; advance: number }> {
  if (!OBJECT_ID.test(customerId)) throw new NotFoundError("Customer");
  const id = idOf(customerId);
  const [ctx, records, deposits, advances] = await Promise.all([
    accountingContext(),
    openDuesIn(null, customerId, dueScope(viewer)),
    db
      .select({ _id: sales._id, number: sales.number, locationId: sales.locationId, soldAt: sales.soldAt, total: sales.total, due: sales.due })
      .from(sales)
      .where(and(eq(sales.customerId, id), ne(sales.status, "voided"), eq(sales.dueKind, "deposit"), gt(sales.due, 0), inBranches(viewer.scope, sales.locationId)))
      .orderBy(asc(sales.soldAt)),
    db
      .select({ total: sql<number>`coalesce(sum(${customerReceipts.unallocatedAmount}), 0)`.mapWith(Number) })
      .from(customerReceipts)
      .where(
        and(
          eq(customerReceipts.customerId, id),
          eq(customerReceipts.status, "posted"),
          gt(customerReceipts.unallocatedAmount, 0),
          inBranches(viewer.scope, customerReceipts.locationId),
        ),
      ),
  ]);
  const names = await locationNames([...records.map((row) => row.locationId), ...deposits.map((sale) => sale.locationId)]);
  const where = (locationId: string) => ({ id: String(locationId), name: names.get(String(locationId)) ?? "" });
  const dues = [...records]
    .sort((a, b) => compareDuesForPayment(openDueOf(a), openDueOf(b)))
    .map((record) => ({
      kind: record.kind,
      id: record.id,
      number: record.number,
      soldAt: record.soldAt.toISOString(),
      location: where(record.locationId),
      total: record.total,
      due: record.due,
    }));
  return {
    currency: ctx.currency,
    dues,
    deposits: deposits.map((sale) => ({
      saleId: String(sale._id),
      number: sale.number,
      soldAt: new Date(sale.soldAt).toISOString(),
      location: where(sale.locationId),
      total: sale.total,
      due: sale.due,
    })),
    advance: quantizeToCurrency(advances[0]?.total ?? 0, ctx.currency),
  };
}

// ---------------------------------------------------------------------------
// Catering port (posmic CG-18 / BT Catering C2, D-806): an event's advance applied to its final bill, or kept on a cancel
// ---------------------------------------------------------------------------

/**
 * Applies `amount` of a receipt's advance to a catering event's final sale, inside the sale's transaction. The sale was paid
 * by the `catering_advance` tender, which posts to accounts receivable (lib/catering/close/catering-advance-tender.ts); this
 * allocation's own journal is Dr customer advances / Cr accounts receivable (keyed by its batch), so the two net to Dr
 * customer advances / Cr the sale. The sale's due is not touched (the tender paid it): a reversed receipt gives the due back
 * to the sale as any allocation does. The postings run after the response. The key makes a retry change nothing.
 */
export async function applyAdvanceToCateringSaleInTx(
  tx: Tx,
  params: { receiptId: string; sale: { _id: string; number: string; locationId: string }; amount: number; by: { userId: string; name: string }; key: string; now: Date },
): Promise<void> {
  const receipt = await readCustomerReceipt(params.receiptId, tx);
  if (!receipt) throw new NotFoundError("Receipt");
  const key = params.key.slice(0, 200);
  if ((receipt.allocationKeys ?? []).includes(key)) return;
  if (receipt.status !== "posted") throw new ConflictError("This receipt was reversed");
  const q = (value: number) => quantizeToCurrency(value, receipt.currency);
  const amount = q(params.amount);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Apply more than nothing"] });
  if (amount > q(receipt.unallocatedAmount ?? 0)) throw new ValidationError({ amount: [`At most ${q(receipt.unallocatedAmount ?? 0)} of the advance is left`] });
  const allocatedAmount = q((receipt.allocatedAmount ?? 0) + amount);
  const moved = await tx
    .update(customerReceipts)
    .set({ allocatedAmount, unallocatedAmount: q(receipt.amount - allocatedAmount - (receipt.refundedAmount ?? 0)), ...withKey(key) })
    .where(and(eq(customerReceipts._id, receipt._id), eq(customerReceipts.status, "posted"), eq(customerReceipts.unallocatedAmount, receipt.unallocatedAmount)))
    .returning({ id: customerReceipts._id });
  if (moved.length !== 1) throw new ConflictError("This receipt was applied by someone else meanwhile. Reload it and try again.");
  await appendAllocations(tx, receipt._id, [
    { _id: newId(), saleId: params.sale._id, saleNumber: params.sale.number, locationId: params.sale.locationId, amount, at: params.now, batch: allocationBatchOf(key), by: actorOf(params.by) },
  ]);
  afterResponse(() => postCustomerReceiptSafely(receipt._id));
}

/**
 * Keeps part or all of a receipt's advance as income (a catering cancellation's kept part, as Settings → Catering says):
 * written as the advance's refunds are, with the income account `deposits_kept` in place of a cash or bank account, so the
 * advance comes down, nothing leaves a drawer or a bank, and the books get Dr customer advances / Cr Deposits kept (the
 * refund's rule). Inside the caller's transaction; the receipt's posting runs after the response. The key makes a retry
 * change nothing.
 */
export async function keepCustomerAdvanceInTx(
  tx: Tx,
  params: { receiptId: string; amount: number; reason: string; by: { userId: string; name: string }; key: string; now: Date },
): Promise<void> {
  const receipt = await readCustomerReceipt(params.receiptId, tx);
  if (!receipt) throw new NotFoundError("Receipt");
  const key = params.key.slice(0, 200);
  if ((receipt.allocationKeys ?? []).includes(key)) return;
  if (receipt.status !== "posted") throw new ConflictError("This receipt was reversed");
  const q = (value: number) => quantizeToCurrency(value, receipt.currency);
  const amount = q(params.amount);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Keep more than nothing"] });
  if (amount > q(receipt.unallocatedAmount ?? 0)) throw new ValidationError({ amount: [`At most ${q(receipt.unallocatedAmount ?? 0)} of the advance is left`] });
  const account = await systemAccount("deposits_kept");
  const kept: CustomerAdvanceRefundRecord = {
    _id: newId(),
    amount,
    at: params.now,
    method: "manual",
    accountId: String(account.id),
    reason: String(params.reason ?? "").trim().slice(0, 500) || "Deposit kept",
    by: actorOf(params.by),
    key,
    reversedAt: null,
    reversedBy: null,
    reversalReason: null,
  };
  const moved = await tx
    .update(customerReceipts)
    .set({ unallocatedAmount: q(receipt.unallocatedAmount - amount), refundedAmount: q((receipt.refundedAmount ?? 0) + amount), ...withKey(key) })
    .where(and(eq(customerReceipts._id, receipt._id), eq(customerReceipts.status, "posted"), eq(customerReceipts.unallocatedAmount, receipt.unallocatedAmount)))
    .returning({ id: customerReceipts._id });
  if (moved.length !== 1) throw new ConflictError("This receipt's advance was applied or paid back by someone else meanwhile. Reload it and try again.");
  await appendAdvanceRefund(tx, receipt._id, kept);
  afterResponse(() => postCustomerReceiptSafely(receipt._id));
}
