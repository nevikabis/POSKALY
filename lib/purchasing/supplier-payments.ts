import "server-only";

import { and, asc, count, desc, eq, exists, gt, ilike, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import { idOf, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { supplierBillPayments, supplierBills, supplierPaymentAllocations, supplierPaymentRefunds, supplierPayments, taxRates } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { billPaymentState } from "@/lib/purchasing/bill-rules";
import { allocationTarget, autoAllocate, planAllocations, type AllocationPlan, type OpenBill } from "@/lib/purchasing/payment-allocation";
import {
  actorColumns,
  nextPosition,
  readSupplierBill,
  readSupplierBills,
  readSupplierPayment,
  refundColumns,
  type SupplierBillRecord,
  type SupplierPaymentAllocationRecord,
  type SupplierPaymentRecord,
} from "@/lib/purchasing/purchase-records";
import type { PurchasingActor, PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import {
  actorRef,
  asValidationError,
  assertVisible,
  branchCondition,
  businessContext,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  purchasingSettings,
  requireBranch,
  requireSupplier,
} from "@/lib/purchasing/purchasing-context";
import type {
  AllocateSupplierPaymentInput,
  RecordSupplierPaymentInput,
  SupplierPaymentListQuery,
} from "@/lib/purchasing/purchasing-schemas";
import { checkSupplierPayment } from "@/lib/purchasing/purchase-validation";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { adjustSupplierPayable } from "@/lib/suppliers/supplier-balances";
import { postSupplierPaymentSafely } from "@/lib/accounting/post-events";
import { cashBranchOf, defaultMoneyAccountId, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { accountLabels, allocationBatchOf, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { daysBetween } from "@/lib/accounting/aging";
import { saysCash } from "@/lib/purchasing/payment-method";
import { businessDay } from "@/lib/dates/business-time";
import { openOpeningDuesIn, payOpeningDue, restoreOpeningDue, type OpeningDueLike } from "@/lib/purchasing/opening-due-link";
import { buildSupplierRefund, SUPPLIER_REFUND_PERMISSION, supplierRefundView, type SupplierRefundView } from "@/lib/purchasing/supplier-refunds";
import type { RecordSupplierRefundInput } from "@/lib/purchasing/purchasing-schemas";

/**
 * Supplier payments: money paid to a supplier from a branch, allocated
 * across their open bills (the arithmetic is lib/purchasing/
 * payment-allocation.ts). What is not allocated stays an advance (the owner's
 * decision) and can be allocated to a later bill (`allocateSupplierPayment`).
 *
 * The sequence follows main-app's expense settlement: the bills are read and
 * claimed inside one transaction with the payment, each bill's paid amount is
 * a compare-and-set on what was read, and a bill is never paid before its
 * date. The payment, the bills and the supplier's payable cache move together.
 *
 * G2: the payment names the cash or bank account the money left (its
 * journal: Dr AP per bill, Dr supplier advances for the rest, Cr that
 * account), and a payment is never edited: `reverseSupplierPayment` takes
 * every allocation off its bill, puts the amount back on the supplier's
 * payable and posts the mirror of its journals (`accounting.reverse`).
 *
 * An advance no bill will take can be paid back by the supplier
 * (`refundSupplierAdvance`): it comes off the unallocated rest into a cash or
 * bank account, and the supplier's payable goes back up by it. A payment with
 * a refund is never reversed.
 *
 * Money review gap 1: a payment out of a cash account must leave it at or
 * above zero in the books (lib/accounting/cash-guard.ts), as an expense's
 * must; someone who keeps the books may record it anyway. A reversal is never
 * refused. Gap 2: a branch's cash it left (or a refund came into) is stored
 * with its branch (`accountLocationId`), so the journal books the cash there.
 *
 * On PostgreSQL a payment is a `supplier_payments` row with its allocations
 * and refunds in child tables; a bill lists it in `supplier_bill_payments`
 * (lib/purchasing/purchase-records.ts). The payment's row is written before
 * the bills' rows that name it (a foreign key).
 */

const REFUNDED = "The supplier paid back part of this payment's advance: it cannot be reversed";

export interface SupplierPaymentView {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  paidAt: string;
  /** What it settles with the supplier (money paid plus any tax withheld). */
  amount: number;
  /** G16: the tax held back for the tax office (0: none); the account paid `amount − withheldAmount`. */
  withheldAmount: number;
  withholding?: { name: string; rate: number | null };
  currency: string;
  method?: string;
  /** G2: the account the money left (absent on a payment made before G2). */
  account?: AccountLabel;
  reference?: string;
  note?: string;
  /** Each pays a bill (`billId`) or, G2, an opening due (`openingDueId`); `billNumber` is that document's number. */
  allocations: Array<{ id: string; billId: string | null; openingDueId?: string; billNumber: string; amount: number; at: string; by?: string }>;
  allocatedAmount: number;
  unallocatedAmount: number;
  /** What the supplier paid back of the advance. */
  refunds: SupplierRefundView[];
  refundedAmount: number;
  status: "posted" | "reversed";
  reversedAt?: string;
  reversedBy?: string;
  reversalReason?: string;
  createdBy?: string;
  can: { allocate: boolean; reverse: boolean; refund: boolean };
  createdAt: string;
}

export interface SupplierPaymentListRow {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  paidAt: string;
  amount: number;
  allocatedAmount: number;
  unallocatedAmount: number;
  currency: string;
  method?: string;
  reference?: string;
  status: "posted" | "reversed";
  bills: number;
}

function viewPaymentWith(
  doc: SupplierPaymentRecord,
  viewer: PurchasingViewer,
  locationName: string,
  account?: AccountLabel,
): SupplierPaymentView {
  const posted = (doc.status ?? "posted") === "posted";
  return {
    id: String(doc._id),
    number: doc.number,
    supplier: { id: String(doc.supplierId), name: doc.supplierName },
    location: { id: String(doc.locationId), name: locationName },
    paidAt: doc.paidAt.toISOString(),
    amount: doc.amount,
    withheldAmount: doc.withheldAmount ?? 0,
    ...(doc.withholding ? { withholding: { name: doc.withholding.name, rate: doc.withholding.rate } } : {}),
    currency: doc.currency,
    ...(doc.method ? { method: doc.method } : {}),
    ...(doc.accountId && account ? { account } : {}),
    ...(doc.reference ? { reference: doc.reference } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    allocations: (doc.allocations ?? []).map((row) => ({
      id: String(row._id),
      billId: row.billId ? String(row.billId) : null,
      ...(row.openingDueId ? { openingDueId: String(row.openingDueId) } : {}),
      billNumber: row.billNumber,
      amount: row.amount,
      at: row.at.toISOString(),
      ...(row.by?.name ? { by: row.by.name } : {}),
    })),
    allocatedAmount: doc.allocatedAmount ?? 0,
    unallocatedAmount: doc.unallocatedAmount ?? 0,
    refunds: (doc.refunds ?? []).map(supplierRefundView),
    refundedAmount: doc.refundedAmount ?? 0,
    status: posted ? "posted" : "reversed",
    ...(doc.reversedAt ? { reversedAt: doc.reversedAt.toISOString() } : {}),
    ...(doc.reversedBy?.name ? { reversedBy: doc.reversedBy.name } : {}),
    ...(doc.reversalReason ? { reversalReason: doc.reversalReason } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    can: {
      allocate: posted && hasPermission(viewer.permissions, "purchasing.pay") && (doc.unallocatedAmount ?? 0) > 0,
      reverse: posted && !((doc.refundedAmount ?? 0) > 0) && hasPermission(viewer.permissions, "accounting.reverse") && paymentReachable(doc, viewer),
      // The money comes back into the payment's branch: the viewer works there.
      refund:
        posted &&
        (doc.unallocatedAmount ?? 0) > 0 &&
        hasPermission(viewer.permissions, SUPPLIER_REFUND_PERMISSION) &&
        (viewer.scope.locationIds === null || viewer.scope.locationIds.includes(String(doc.locationId))),
    },
    createdAt: doc.createdAt.toISOString(),
  };
}

/** Every branch the payment touches is the viewer's (its own and its bills'). */
function paymentReachable(doc: Pick<SupplierPaymentRecord, "locationId" | "allocations">, viewer: PurchasingViewer): boolean {
  const ids = viewer.scope.locationIds;
  if (ids === null) return true;
  return [doc.locationId, ...(doc.allocations ?? []).map((row) => row.locationId ?? doc.locationId)].every((id) => ids.includes(String(id)));
}

async function viewPayment(doc: SupplierPaymentRecord, viewer: PurchasingViewer): Promise<SupplierPaymentView> {
  const [names, accounts] = await Promise.all([locationNames([doc.locationId]), accountLabels([doc.accountId])]);
  return viewPaymentWith(doc, viewer, names.get(String(doc.locationId)) ?? "", doc.accountId ? labelOf(accounts, doc.accountId) : undefined);
}

/** The payment, if this viewer may see the branch it was paid from (404 otherwise). */
export async function loadSupplierPayment(id: string, viewer: PurchasingViewer): Promise<SupplierPaymentRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Supplier payment");
  const doc = await readSupplierPayment(id);
  if (!doc) throw new NotFoundError("Supplier payment");
  assertVisible(viewer, doc.locationId, "Supplier payment");
  return doc;
}

/** The payment a request key made, if any. */
async function paymentByRequestKey(requestKey: string): Promise<SupplierPaymentRecord | null> {
  const [row] = await db.select({ _id: supplierPayments._id }).from(supplierPayments).where(eq(supplierPayments.requestKey, requestKey)).limit(1);
  return row ? readSupplierPayment(row._id) : null;
}

const day = (value: Date) => value.toISOString().slice(0, 10);

/** What a payment can pay: a bill, or (G2) an opening due carried over from the old system. */
type PayableRecord =
  | { kind: "bill"; id: string; number: string; locationId: string; billDate: Date; dueDate: Date; dueAmount: number; bill: SupplierBillRecord }
  | { kind: "opening_due"; id: string; number: string; locationId: string; billDate: Date; dueDate: Date; dueAmount: number; opening: OpeningDueLike };

function openBillOf(record: PayableRecord, supplierId: string): OpenBill {
  return { id: record.id, kind: record.kind, supplierId, dueAmount: record.dueAmount, dueDate: record.dueDate, billDate: record.billDate, number: record.number };
}

const DAY_MS = 86_400_000;

/** A supplier's open bills and opening dues as this transaction sees them, limited to the branches the actor may see. */
async function openBillsIn(tx: Tx, supplierId: string, actor: PurchasingViewer): Promise<PayableRecord[]> {
  const bills = await readSupplierBills(
    tx,
    and(eq(supplierBills.supplierId, idOf(supplierId)), gt(supplierBills.dueAmount, 0), branchCondition(actor, supplierBills.locationId)),
    { orderBy: [asc(supplierBills.dueDate), asc(supplierBills._id)] },
  );
  const openings = await openOpeningDuesIn(tx, "supplier", supplierId, actor.scope);
  return [
    ...bills.map((bill): PayableRecord => ({
      kind: "bill",
      id: String(bill._id),
      number: bill.number,
      locationId: bill.locationId,
      billDate: new Date(bill.billDate),
      dueDate: new Date(bill.dueDate),
      dueAmount: bill.dueAmount,
      bill,
    })),
    ...openings.map((opening): PayableRecord => ({
      kind: "opening_due",
      id: String(opening._id),
      number: opening.number,
      locationId: opening.locationId,
      billDate: new Date(opening.date),
      dueDate: new Date(new Date(opening.date).getTime() + daysBetween(opening.day, opening.dueDay) * DAY_MS),
      dueAmount: opening.due,
      opening,
    })),
  ];
}

/** The allocation rows a plan makes, one per bill or opening due it pays. */
function allocationsOf(
  records: readonly PayableRecord[],
  plan: AllocationPlan,
  payment: { at: Date; batch: string },
  actor: Pick<PurchasingViewer, "userId" | "name">,
): SupplierPaymentAllocationRecord[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  return plan.allocations.map((allocation) => {
    const record = byId.get(allocationTarget(allocation))!;
    return {
      _id: newId(),
      ...(record.kind === "opening_due" ? { openingDueId: record.id } : { billId: record.id }),
      billNumber: record.number,
      locationId: record.locationId,
      amount: allocation.amount,
      at: payment.at,
      batch: payment.batch,
      by: actorRef(actor),
    };
  });
}

/**
 * Pays each bill its allocation: a compare-and-set on the paid amount this
 * transaction read, the due and status worked out from it, the payment listed
 * on the bill. An opening due (G2): accounting's compare-and-set on its due.
 */
async function payBills(
  tx: Tx,
  records: readonly PayableRecord[],
  plan: AllocationPlan,
  payment: { id: string; number: string; at: Date },
  currency: string,
): Promise<void> {
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const allocation of plan.allocations) {
    const record = byId.get(allocationTarget(allocation))!;
    if (record.kind === "opening_due") {
      await payOpeningDue(tx, record.opening, allocation.amount, currency);
      continue;
    }
    const bill = record.bill;
    const paidAmount = quantizeToCurrency((bill.paidAmount ?? 0) + allocation.amount, currency);
    const state = billPaymentState({ total: bill.total, paidAmount, creditedAmount: bill.creditedAmount }, currency);
    const [updated] = await tx
      .update(supplierBills)
      .set({ paidAmount, dueAmount: state.dueAmount, status: state.status })
      .where(
        and(
          eq(supplierBills._id, bill._id),
          ne(supplierBills.status, "void"),
          eq(supplierBills.paidAmount, bill.paidAmount ?? 0),
          eq(supplierBills.creditedAmount, bill.creditedAmount ?? 0),
        ),
      )
      .returning({ _id: supplierBills._id });
    if (!updated) throw new ConflictError(`${bill.number} was paid, credited or voided meanwhile. Reload and try again.`);
    await tx.insert(supplierBillPayments).values({
      _id: newId(),
      supplierBillId: bill._id,
      position: nextPosition(supplierBillPayments, supplierBillPayments.position, supplierBillPayments.supplierBillId, bill._id),
      paymentId: payment.id,
      paymentNumber: payment.number,
      amount: allocation.amount,
      at: payment.at,
    });
  }
}

/** A payment's allocations appended to its `supplier_payment_allocations`, after the ones it has. */
async function insertAllocations(tx: Tx, paymentId: string, after: number, allocations: readonly SupplierPaymentAllocationRecord[]): Promise<void> {
  if (allocations.length === 0) return;
  await tx.insert(supplierPaymentAllocations).values(
    allocations.map((row, index) => {
      const by = actorColumns(row.by);
      return {
        _id: row._id,
        supplierPaymentId: paymentId,
        position: after + index,
        billId: row.billId ? idOf(row.billId) : null,
        openingDueId: row.openingDueId ? idOf(row.openingDueId) : null,
        billNumber: row.billNumber,
        locationId: row.locationId ? idOf(row.locationId) : null,
        amount: row.amount,
        at: row.at,
        batch: row.batch ?? null,
        byUserId: by.userId,
        byName: by.name,
      };
    }),
  );
}

function planFor(params: {
  available: number;
  supplierId: string;
  bills: readonly PayableRecord[];
  input: Pick<RecordSupplierPaymentInput, "allocations" | "autoAllocate">;
  currency: string;
}): AllocationPlan {
  const open = params.bills.map((record) => openBillOf(record, params.supplierId));
  try {
    return params.input.autoAllocate
      ? autoAllocate({ available: params.available, bills: open, currency: params.currency })
      : planAllocations({
          available: params.available,
          supplierId: params.supplierId,
          bills: open,
          allocations: params.input.allocations.map((row) => ({
            ...row,
            ...(row.billId ? { billId: idOf(row.billId) } : {}),
            ...(row.openingDueId ? { openingDueId: idOf(row.openingDueId) } : {}),
          })),
          currency: params.currency,
        });
  } catch (error) {
    throw asValidationError(error);
  }
}

/** `allocation_keys` with the caller's key added, when there is one. */
const withKey = (key: string | undefined) => (key ? { allocationKeys: sql`array_append(${supplierPayments.allocationKeys}, ${key}::text)` } : {});

/**
 * G16: the tax a payment holds back — none unless a withholding rate is
 * chosen (or the supplier has a default one and the payment does not say
 * otherwise): the rate's share of what the payment settles, or the amount the
 * certificate states. Never all of it.
 */
async function withholdingFor(
  input: Pick<RecordSupplierPaymentInput, "withholdingRateId" | "withheldAmount">,
  supplier: { withholdingRateId?: string | null },
  amount: number,
  currency: string,
): Promise<{ amount: number; rate?: { rateId: string; name: string; rate: number } }> {
  const rateId = input.withholdingRateId === undefined ? (supplier.withholdingRateId ?? null) : input.withholdingRateId;
  if (!rateId) {
    if (input.withheldAmount) throw new ValidationError({ withholdingRateId: ["Choose the withholding rate the tax was held back at"] });
    return { amount: 0 };
  }
  const [rate] = await db
    .select({ _id: taxRates._id, name: taxRates.name, rate: taxRates.rate, kind: taxRates.kind })
    .from(taxRates)
    .where(eq(taxRates._id, idOf(rateId)))
    .limit(1);
  if (!rate || rate.kind !== "withholding") throw new ValidationError({ withholdingRateId: ["That withholding rate does not exist"] });
  const worked = quantizeToCurrency((amount * rate.rate) / 100, currency);
  const withheld = typeof input.withheldAmount === "number" ? quantizeToCurrency(input.withheldAmount, currency) : worked;
  if (withheld < 0 || withheld >= amount) throw new ValidationError({ withheldAmount: ["The tax withheld must be less than the payment"] });
  return { amount: withheld, ...(withheld > 0 ? { rate: { rateId: rate._id, name: rate.name, rate: rate.rate } } : {}) };
}

// ---------------------------------------------------------------------------
// Record a payment
// ---------------------------------------------------------------------------

export async function recordSupplierPayment(
  input: RecordSupplierPaymentInput & { requestKey?: string },
  actor: PurchasingActor,
): Promise<SupplierPaymentView> {
  if (!hasPermission(actor.permissions, "purchasing.pay")) throw new AuthorizationError("You cannot pay suppliers");
  try {
    assertLocationAccess(actor.scope, input.locationId);
  } catch {
    throw new AuthorizationError("You can only pay from a branch you work at");
  }
  if (input.requestKey) {
    const existing = await paymentByRequestKey(input.requestKey);
    if (existing) return viewPayment(existing, actor);
  }
  const [supplier, , settings] = await Promise.all([
    requireSupplier(input.supplierId, { active: false }),
    requireBranch(input.locationId),
    purchasingSettings(),
  ]);
  const amount = quantizeToCurrency(input.amount, settings.currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["A payment pays something"] });
  const paidAt = input.paidAt ?? new Date();
  // Money moves when it moves: a payment is never dated after today (as receipts and opening dues).
  const { timezone } = await businessContext();
  if (day(paidAt) > businessDay(new Date(), timezone)) throw new ValidationError({ paidAt: ["A date in the future cannot be used"] });
  // G2: the account the money leaves; by default the branch's cash when the words say cash (in any language), else the default bank.
  const account = await requireMoneyAccount(
    input.accountId ?? (await defaultMoneyAccountId(saysCash(input.method) ? "cash" : "bank", input.locationId)),
    { scope: actor.scope, withTransit: true },
  );
  // Money review gap 2: a branch's cash sits at its own branch on the journal, whichever branch pays.
  const accountLocationId = await cashBranchOf(account);
  // G16: tax held back for the tax office — the supplier's default rate, or the one chosen; the account pays the rest.
  const withholding = await withholdingFor(input, supplier, amount, settings.currency);
  // Money review gap 1: the cash it leaves must be there (409 CASH_SHORT), unless the books' keeper records it anyway.
  const cash = await checkCashCovers(account, quantizeToCurrency(amount - withholding.amount, settings.currency), {
    permissions: actor.permissions,
    currency: settings.currency,
    allowOverdraw: input.allowOverdraw,
  });
  const number = await nextDocumentNumberFor("payment", { seedFrom: { column: supplierPayments.number }, locationId: input.locationId });
  const paymentId = newId();

  let saved: SupplierPaymentRecord;
  try {
    saved = await withTransaction("purchasing.supplier_payment", async (tx) => {
      const all = await openBillsIn(tx, supplier.id, actor);
      // A bill (or opening due) is never paid before its date: an automatic allocation passes over a later one.
      const bills = input.autoAllocate ? all.filter((bill) => day(bill.billDate) <= day(paidAt)) : all;
      const plan = planFor({ available: amount, supplierId: idOf(supplier.id), bills, input, currency: settings.currency });
      const byId = new Map(bills.map((bill) => [bill.id, bill]));
      plan.allocations.forEach((allocation, index) => {
        const bill = byId.get(allocationTarget(allocation))!;
        if (day(bill.billDate) > day(paidAt)) {
          throw new ValidationError(
            bill.kind === "bill"
              ? { [`allocations.${index}.billId`]: [`${bill.number} is dated after this payment; a bill cannot be paid before its date`] }
              : { [`allocations.${index}.openingDueId`]: [`${bill.number} is dated after this payment; it cannot be paid before its day`] },
          );
        }
      });
      const allocations = allocationsOf(bills, plan, { at: paidAt, batch: "payment" }, actor);
      const doc: Omit<SupplierPaymentRecord, "createdAt" | "updatedAt"> = {
        _id: paymentId,
        number,
        supplierId: idOf(supplier.id),
        supplierName: supplier.name,
        locationId: idOf(input.locationId),
        paidAt,
        amount,
        ...(withholding.amount > 0 ? { withheldAmount: withholding.amount, withholding: withholding.rate } : {}),
        currency: settings.currency,
        ...(input.method ? { method: input.method } : {}),
        accountId: idOf(account._id),
        ...(accountLocationId ? { accountLocationId: idOf(accountLocationId) } : {}),
        ...(input.reference ? { reference: input.reference } : {}),
        ...(input.note ? { note: input.note } : {}),
        allocations,
        allocatedAmount: plan.allocated,
        unallocatedAmount: plan.unallocated,
        refunds: [],
        refundedAmount: 0,
        allocationKeys: [],
        status: "posted",
        createdBy: actorRef(actor),
        ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      };
      checkSupplierPayment(doc);
      const now = new Date();
      const createdBy = actorColumns(doc.createdBy);
      await tx.insert(supplierPayments).values({
        _id: doc._id,
        number: doc.number,
        supplierId: doc.supplierId,
        supplierName: doc.supplierName,
        locationId: doc.locationId,
        paidAt: doc.paidAt,
        amount: doc.amount,
        withheldAmount: doc.withheldAmount ?? 0,
        withholdingRateId: doc.withholding?.rateId ?? null,
        withholdingName: doc.withholding?.name ?? null,
        withholdingRate: doc.withholding?.rate ?? null,
        currency: doc.currency,
        method: doc.method ?? null,
        accountId: doc.accountId ?? null,
        accountLocationId: doc.accountLocationId ?? null,
        reference: doc.reference ?? null,
        note: doc.note ?? null,
        allocatedAmount: doc.allocatedAmount,
        unallocatedAmount: doc.unallocatedAmount,
        refundedAmount: 0,
        allocationKeys: [],
        status: "posted",
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        requestKey: doc.requestKey ?? null,
        createdAt: now,
        updatedAt: now,
      });
      await payBills(tx, bills, plan, { id: paymentId, number, at: paidAt }, settings.currency);
      await insertAllocations(tx, paymentId, 0, allocations);
      await adjustSupplierPayable(supplier.id, -amount, { tx, currency: settings.currency });
      return (await readSupplierPayment(paymentId, tx))!;
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await paymentByRequestKey(input.requestKey);
      if (winner) return viewPayment(winner, actor);
    }
    throw error;
  }

  // accounting: supplier_payment (Dr AP per bill, Dr supplier_advances for the rest, Cr the account)
  await postSupplierPaymentSafely(saved._id);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "payment",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `Paid ${saved.supplierName} ${saved.amount} (${saved.number})${saved.unallocatedAmount > 0 ? `, ${saved.unallocatedAmount} as an advance` : ""}${
        cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${saved.currency}` : ""
      }`,
      after: {
        kind: "supplier_payment",
        amount: saved.amount,
        ...(saved.withheldAmount ? { withheld: saved.withheldAmount } : {}),
        allocated: saved.allocatedAmount,
        unallocated: saved.unallocatedAmount,
        bills: saved.allocations.map((row) => row.billNumber),
        ...(cash ? { overdrawn: cash.overdrawn } : {}),
      },
    },
  });
  return viewPayment(saved, actor);
}

// ---------------------------------------------------------------------------
// Allocate what a payment left unallocated (an advance)
// ---------------------------------------------------------------------------

/**
 * Allocates a payment's unallocated rest to open bills. No money moves and
 * the supplier's payable stays as it is (the payment already lowered it);
 * the bills' dues come down. The caller's key makes a retry change nothing.
 */
export async function allocateSupplierPayment(
  id: string,
  input: AllocateSupplierPaymentInput,
  actor: PurchasingActor,
  requestKey?: string,
): Promise<SupplierPaymentView> {
  if (!hasPermission(actor.permissions, "purchasing.pay")) throw new AuthorizationError("You cannot pay suppliers");
  const current = await loadSupplierPayment(id, actor);
  const key = requestKey?.trim() ? `${actor.userId}:${requestKey.trim()}`.slice(0, 200) : undefined;
  if (key && (current.allocationKeys ?? []).includes(key)) return viewPayment(current, actor);
  if ((current.status ?? "posted") !== "posted") throw new ConflictError("This payment was reversed");
  if (!((current.unallocatedAmount ?? 0) > 0)) throw new ValidationError({ allocations: ["Everything on this payment is allocated already"] });
  const batch = key ? allocationBatchOf(key) : newId();
  const now = new Date();

  const saved = await withTransaction("purchasing.supplier_payment.allocate", async (tx) => {
    const payment = await readSupplierPayment(current._id, tx);
    if (!payment) throw new NotFoundError("Supplier payment");
    if (key && (payment.allocationKeys ?? []).includes(key)) return payment;
    if ((payment.status ?? "posted") !== "posted") throw new ConflictError("This payment was reversed");
    const all = await openBillsIn(tx, String(payment.supplierId), actor);
    // Allocated today: a bill (or opening due) dated after today waits, as when the payment was made.
    const bills = input.autoAllocate ? all.filter((bill) => day(bill.billDate) <= day(now)) : all;
    const plan = planFor({ available: payment.unallocatedAmount, supplierId: String(payment.supplierId), bills, input, currency: payment.currency });
    if (plan.allocations.length === 0) throw new ValidationError({ allocations: ["Choose at least one bill to allocate to"] });
    const byId = new Map(bills.map((bill) => [bill.id, bill]));
    plan.allocations.forEach((allocation, index) => {
      const bill = byId.get(allocationTarget(allocation))!;
      if (day(bill.billDate) > day(now)) {
        throw new ValidationError({ [`allocations.${index}.${bill.kind === "bill" ? "billId" : "openingDueId"}`]: [`${bill.number} is dated after today; it cannot be paid before its date`] });
      }
    });
    const allocations = allocationsOf(bills, plan, { at: now, batch }, actor);
    const allocatedAmount = quantizeToCurrency((payment.allocatedAmount ?? 0) + plan.allocated, payment.currency);
    const [updated] = await tx
      .update(supplierPayments)
      .set({
        allocatedAmount,
        // What the supplier paid back of the advance is not with them any more.
        unallocatedAmount: quantizeToCurrency(payment.amount - allocatedAmount - (payment.refundedAmount ?? 0), payment.currency),
        ...withKey(key),
      })
      .where(and(eq(supplierPayments._id, payment._id), ne(supplierPayments.status, "reversed"), eq(supplierPayments.unallocatedAmount, payment.unallocatedAmount)))
      .returning({ _id: supplierPayments._id });
    if (!updated) throw new ConflictError("This payment was allocated by someone else meanwhile. Reload it and try again.");
    await payBills(tx, bills, plan, { id: payment._id, number: payment.number, at: now }, payment.currency);
    await insertAllocations(tx, payment._id, payment.allocations.length, allocations);
    return (await readSupplierPayment(payment._id, tx))!;
  });

  // accounting: supplier_payment_allocation (Dr AP per bill / Cr supplier_advances, keyed by the batch)
  await postSupplierPaymentSafely(saved._id);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "payment",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: { summary: `Allocated ${saved.number} to bills`, after: { allocated: saved.allocatedAmount, unallocated: saved.unallocatedAmount } },
  });
  return viewPayment(saved, actor);
}

// ---------------------------------------------------------------------------
// The supplier pays back an advance
// ---------------------------------------------------------------------------

/**
 * Money the supplier paid back of what a payment left unallocated: into a
 * cash or bank account at the payment's branch. The advance comes down, the
 * supplier's payable goes back up by the amount, and the books get Dr that
 * account / Cr supplier advances. The caller's key makes a retry change
 * nothing.
 */
export async function refundSupplierAdvance(
  id: string,
  input: RecordSupplierRefundInput,
  actor: PurchasingActor,
  requestKey?: string,
): Promise<SupplierPaymentView> {
  if (!hasPermission(actor.permissions, SUPPLIER_REFUND_PERMISSION)) throw new AuthorizationError("You cannot record supplier refunds");
  const current = await loadSupplierPayment(id, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("You can only record money coming into a branch you work at");
  }
  const key = requestKey?.trim() ? `${actor.userId}:${requestKey.trim()}`.slice(0, 200) : undefined;
  if (key && (current.allocationKeys ?? []).includes(key)) return viewPayment(current, actor);
  if ((current.status ?? "posted") !== "posted") throw new ConflictError("This payment was reversed");
  // G16: the tax held back went to the tax office, not to the supplier: it is never paid back.
  const refundable = (payment: { unallocatedAmount?: number; withheldAmount?: number; currency: string }) =>
    quantizeToCurrency(Math.max(0, (payment.unallocatedAmount ?? 0) - (payment.withheldAmount ?? 0)), payment.currency);
  const refund = await buildSupplierRefund(input, {
    available: refundable(current),
    notBefore: current.paidAt,
    locationId: String(current.locationId),
    currency: current.currency,
    actor,
    key,
  });

  const saved = await withTransaction("purchasing.supplier_payment.refund", async (tx) => {
    const payment = await readSupplierPayment(current._id, tx);
    if (!payment) throw new NotFoundError("Supplier payment");
    if (key && (payment.allocationKeys ?? []).includes(key)) return payment;
    if ((payment.status ?? "posted") !== "posted") throw new ConflictError("This payment was reversed");
    const q = (value: number) => quantizeToCurrency(value, payment.currency);
    if (refund.amount > refundable(payment)) {
      throw new ValidationError({ amount: [`At most ${refundable(payment)} is left to pay back`] });
    }
    const [updated] = await tx
      .update(supplierPayments)
      .set({
        unallocatedAmount: q(payment.unallocatedAmount - refund.amount),
        refundedAmount: q((payment.refundedAmount ?? 0) + refund.amount),
        ...withKey(key),
      })
      .where(and(eq(supplierPayments._id, payment._id), ne(supplierPayments.status, "reversed"), eq(supplierPayments.unallocatedAmount, payment.unallocatedAmount)))
      .returning({ _id: supplierPayments._id });
    if (!updated) throw new ConflictError("This payment's advance was allocated or refunded by someone else meanwhile. Reload it and try again.");
    await tx.insert(supplierPaymentRefunds).values({ ...refundColumns(refund), supplierPaymentId: payment._id, position: payment.refunds.length });
    await adjustSupplierPayable(payment.supplierId, refund.amount, { tx, currency: payment.currency });
    return (await readSupplierPayment(payment._id, tx))!;
  });

  // accounting: supplier_payment (refund: Dr the account / Cr supplier advances, keyed by the refund)
  await postSupplierPaymentSafely(saved._id);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "payment",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `${saved.supplierName} paid back ${refund.amount} ${saved.currency} of the advance on ${saved.number}`,
      after: { refunded: saved.refundedAmount, unallocated: saved.unallocatedAmount },
    },
  });
  return viewPayment(saved, actor);
}

// ---------------------------------------------------------------------------
// Reverse a payment (G2)
// ---------------------------------------------------------------------------

/**
 * Undoes a payment (a bounced cheque, a payment recorded by mistake): every
 * bill it paid owes that amount again (a compare-and-set on each bill's paid
 * amount, its payment row marked reversed), the supplier's payable goes back
 * up by the whole amount, its advance is gone, and the books get the mirror
 * of its journals, dated now. Once only; a second call answers the reversed
 * payment. Needs `accounting.reverse` and every branch the payment touched.
 */
export async function reverseSupplierPayment(
  id: string,
  input: { reason: string },
  actor: PurchasingActor,
): Promise<SupplierPaymentView> {
  if (!hasPermission(actor.permissions, "accounting.reverse")) throw new AuthorizationError("You cannot reverse payments");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the payment is reversed"] });
  const current = await loadSupplierPayment(id, actor);
  if ((current.status ?? "posted") === "reversed") return viewPayment(current, actor);
  if (!paymentReachable(current, actor)) throw new AuthorizationError("This payment paid bills at branches you do not work at");
  if ((current.refundedAmount ?? 0) > 0) throw new ConflictError(REFUNDED);
  const now = new Date();
  const reversedBy = actorColumns(actorRef(actor));

  const saved = await withTransaction("purchasing.supplier_payment.reverse", async (tx) => {
    const [claimedRow] = await tx
      .update(supplierPayments)
      .set({ status: "reversed", reversedAt: now, reversedByUserId: reversedBy.userId, reversedByName: reversedBy.name, reversalReason: reason, unallocatedAmount: 0 })
      // A refund landing meanwhile keeps the payment as it is.
      .where(and(eq(supplierPayments._id, current._id), ne(supplierPayments.status, "reversed"), sql`not (${supplierPayments.refundedAmount} > 0)`))
      .returning({ _id: supplierPayments._id });
    if (!claimedRow) return null;
    const claimed = (await readSupplierPayment(claimedRow._id, tx))!;
    // Checked again on what is reversed: an allocation made since the first read may sit at another branch.
    if (!paymentReachable(claimed, actor)) throw new AuthorizationError("This payment paid bills at branches you do not work at");
    const byBill = new Map<string, number>();
    for (const row of claimed.allocations ?? []) {
      // G2: what it paid of an opening due goes back on that due.
      if (row.openingDueId) {
        await restoreOpeningDue(tx, String(row.openingDueId), row.amount, claimed.currency);
        continue;
      }
      byBill.set(String(row.billId), quantizeToCurrency((byBill.get(String(row.billId)) ?? 0) + row.amount, claimed.currency));
    }
    for (const [billId, amount] of byBill) {
      const bill = await readSupplierBill(billId, tx);
      if (!bill) throw new ConflictError("A bill this payment paid is missing");
      const paidAmount = quantizeToCurrency((bill.paidAmount ?? 0) - amount, claimed.currency);
      if (paidAmount < 0) throw new ConflictError(`${bill.number} shows less paid than this payment paid it`);
      const state = billPaymentState({ total: bill.total, paidAmount, creditedAmount: bill.creditedAmount }, claimed.currency);
      const [updated] = await tx
        .update(supplierBills)
        .set({ paidAmount, dueAmount: state.dueAmount, status: state.status })
        .where(and(eq(supplierBills._id, bill._id), eq(supplierBills.paidAmount, bill.paidAmount ?? 0), eq(supplierBills.creditedAmount, bill.creditedAmount ?? 0)))
        .returning({ _id: supplierBills._id });
      if (!updated) throw new ConflictError(`${bill.number} was paid or credited meanwhile. Reload and try again.`);
      await tx
        .update(supplierBillPayments)
        .set({ reversedAt: now })
        .where(and(eq(supplierBillPayments.supplierBillId, bill._id), eq(supplierBillPayments.paymentId, claimed._id), isNull(supplierBillPayments.reversedAt)));
    }
    await adjustSupplierPayable(claimed.supplierId, claimed.amount, { tx, currency: claimed.currency });
    return claimed;
  });
  if (!saved) {
    // Reversed by someone else meanwhile (the answer), or refunded meanwhile (a refusal).
    const fresh = await loadSupplierPayment(id, actor);
    if ((fresh.status ?? "posted") !== "reversed" && (fresh.refundedAmount ?? 0) > 0) throw new ConflictError(REFUNDED);
    return viewPayment(fresh, actor);
  }

  // accounting: supplier_payment (reversed: the mirror of every journal it posted, dated now)
  await postSupplierPaymentSafely(saved._id);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "payment",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      before: { status: "posted" },
      after: { status: "reversed" },
      summary: `Reversed ${saved.number} (${saved.amount} ${saved.currency} to ${saved.supplierName}): ${reason}`,
    },
  });
  return viewPayment(saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getSupplierPayment(id: string, viewer: PurchasingViewer): Promise<SupplierPaymentView> {
  return viewPayment(await loadSupplierPayment(id, viewer), viewer);
}

async function supplierPaymentListFilter(query: SupplierPaymentListQuery, viewer: PurchasingViewer): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    branchCondition(viewer, supplierPayments.locationId, query.location),
    withinWindow(supplierPayments.paidAt, await inventoryDateWindow(query.date)),
  ];
  if (query.allocation === "advance") conditions.push(gt(supplierPayments.unallocatedAmount, 0));
  if (query.status === "reversed") conditions.push(eq(supplierPayments.status, "reversed"));
  else if (query.status === "posted") conditions.push(ne(supplierPayments.status, "reversed"));
  if (query.supplierId) conditions.push(eq(supplierPayments.supplierId, idOf(query.supplierId)));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(
      or(
        ilike(supplierPayments.number, pattern),
        ilike(supplierPayments.supplierName, pattern),
        ilike(supplierPayments.reference, pattern),
        exists(
          db
            .select({ one: sql`1` })
            .from(supplierPaymentAllocations)
            .where(and(eq(supplierPaymentAllocations.supplierPaymentId, supplierPayments._id), ilike(supplierPaymentAllocations.billNumber, pattern))),
        ),
      ),
    );
  }
  return and(...conditions);
}

export async function listSupplierPayments(query: SupplierPaymentListQuery, viewer: PurchasingViewer): Promise<ListResult<SupplierPaymentListRow>> {
  const where = await supplierPaymentListFilter(query, viewer);
  const [docs, [{ total }]] = await Promise.all([
    db
      .select({
        _id: supplierPayments._id,
        number: supplierPayments.number,
        supplierId: supplierPayments.supplierId,
        supplierName: supplierPayments.supplierName,
        locationId: supplierPayments.locationId,
        paidAt: supplierPayments.paidAt,
        amount: supplierPayments.amount,
        allocatedAmount: supplierPayments.allocatedAmount,
        unallocatedAmount: supplierPayments.unallocatedAmount,
        currency: supplierPayments.currency,
        method: supplierPayments.method,
        reference: supplierPayments.reference,
        status: supplierPayments.status,
        bills: sql<number>`(select count(distinct coalesce(${supplierPaymentAllocations.billId}, ${supplierPaymentAllocations.openingDueId}))::int from ${supplierPaymentAllocations} where ${supplierPaymentAllocations.supplierPaymentId} = ${supplierPayments._id})`,
      })
      .from(supplierPayments)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(supplierPayments.number), supplier: naturalSortKey(supplierPayments.supplierName), amount: supplierPayments.amount, paidAt: supplierPayments.paidAt },
          [desc(supplierPayments.paidAt), desc(supplierPayments._id)],
        ),
      )
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(supplierPayments).where(where) as Promise<Array<{ total: number }>>,
  ]);
  const names = await locationNames(docs.map((doc) => doc.locationId));
  const rows = docs.map(
    (doc): SupplierPaymentListRow => ({
      id: doc._id,
      number: doc.number,
      supplier: { id: doc.supplierId, name: doc.supplierName },
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      paidAt: doc.paidAt.toISOString(),
      amount: doc.amount,
      allocatedAmount: doc.allocatedAmount ?? 0,
      unallocatedAmount: doc.unallocatedAmount ?? 0,
      currency: doc.currency,
      ...(doc.method ? { method: doc.method } : {}),
      ...(doc.reference ? { reference: doc.reference } : {}),
      status: (doc.status ?? "posted") === "reversed" ? "reversed" : "posted",
      bills: doc.bills,
    }),
  );
  return listResult(rows, query.page, query.limit, total);
}
