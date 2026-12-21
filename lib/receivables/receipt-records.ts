import "server-only";

import { asc, eq, inArray, sql } from "drizzle-orm";
import type { MoneyMethod, PostedStatus } from "@/lib/accounting/money-methods";
import { actorRecord, actorValues, idOrNull } from "@/lib/accounting/books-db";
import { db } from "@/lib/pg/client";
import { customerAdvanceRefunds, customerReceiptAllocations, customerReceipts, customerWriteOffLines, customerWriteOffs } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";

/**
 * Customer receipts and write-offs as the services read and write them: each
 * row with its child rows (allocations and advance refunds; a write-off's
 * lines), in the shape a lean MongoDB read gave the document
 * (models/customer-receipt.model.ts, customer-write-off.model.ts):
 *
 * - ids are 24-hex strings, child rows the arrays again in `position` order;
 * - an actor's `*_user_id` and `*_name` columns are its `{ userId, name }`
 *   again (`createdBy` is `{}` when neither was kept, as its Mongo default;
 *   `by` is left out, `reversedBy` is null);
 * - a NULL column is left out, except the fields the Mongo schema defaulted
 *   to null (`registerId`, `registerSessionId`, the reversal's three, a
 *   write-off's receipt), which stay null.
 *
 * The statements and the aging (lib/receivables/statements.ts,
 * receivables-as-of.ts) read the same tables from Wave 5 on; accounting
 * reads them through lib/accounting/posting-sources.ts.
 */

export interface ReceiptActorRecord {
  userId?: string;
  name?: string;
}

export interface CustomerReceiptAllocationRecord {
  _id: string;
  saleId?: string;
  openingDueId?: string;
  /** The number of the sale or opening due it pays. */
  saleNumber: string;
  locationId: string;
  amount: number;
  at: Date;
  batch: string;
  by?: ReceiptActorRecord;
}

export interface CustomerAdvanceRefundRecord {
  _id: string;
  amount: number;
  at: Date;
  method: MoneyMethod;
  accountId: string;
  accountLocationId?: string;
  reference?: string;
  reason: string;
  by?: ReceiptActorRecord;
  key?: string;
  reversedAt: Date | null;
  reversedBy: ReceiptActorRecord | null;
  reversalReason: string | null;
}

export interface CustomerReceiptRecord {
  _id: string;
  number: string;
  customerId: string;
  customerName: string;
  locationId: string;
  channel: "backoffice" | "pos";
  registerId: string | null;
  registerSessionId: string | null;
  receivedAt: Date;
  method: MoneyMethod;
  accountId: string;
  accountLocationId?: string;
  amount: number;
  currency: string;
  reference?: string;
  note?: string;
  allocations: CustomerReceiptAllocationRecord[];
  allocatedAmount: number;
  unallocatedAmount: number;
  allocationKeys: string[];
  refunds: CustomerAdvanceRefundRecord[];
  refundedAmount: number;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ReceiptActorRecord | null;
  reversalReason: string | null;
  createdBy: ReceiptActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type WriteOffKind = "settlement" | "bad_debt";

export interface CustomerWriteOffLineRecord {
  _id: string;
  saleId?: string;
  openingDueId?: string;
  /** The sale's or opening due's number. */
  number: string;
  locationId: string;
  amount: number;
}

export interface CustomerWriteOffRecord {
  _id: string;
  customerId: string;
  customerName: string;
  kind: WriteOffKind;
  receiptId: string | null;
  receiptNumber: string | null;
  writtenOffAt: Date;
  lines: CustomerWriteOffLineRecord[];
  amount: number;
  currency: string;
  reason: string;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ReceiptActorRecord | null;
  reversalReason: string | null;
  createdBy: ReceiptActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type CustomerReceiptRow = typeof customerReceipts.$inferSelect;
export type CustomerWriteOffRow = typeof customerWriteOffs.$inferSelect;

function present<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/** An actor kept, or left out when neither part was. */
function actorOrNone(userId: string | null, name: string | null): ReceiptActorRecord | undefined {
  return userId || name ? actorRecord(userId, name) : undefined;
}

/** The parts of an actor as their two columns' values. */
export function actorColumns(actor: ReceiptActorRecord | null | undefined): { userId: string | null; name: string | null } {
  return actorValues(actor ? { userId: actor.userId ?? null, name: actor.name ?? null } : null);
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

type AllocationRow = typeof customerReceiptAllocations.$inferSelect;
type RefundRow = typeof customerAdvanceRefunds.$inferSelect;

function allocationRecordOf(row: AllocationRow): CustomerReceiptAllocationRecord {
  const by = actorOrNone(row.byUserId, row.byName);
  return {
    _id: row._id,
    ...present("saleId", row.saleId),
    ...present("openingDueId", row.openingDueId),
    saleNumber: row.saleNumber,
    locationId: row.locationId,
    amount: row.amount,
    at: row.at,
    batch: row.batch,
    ...(by ? { by } : {}),
  };
}

function refundRecordOf(row: RefundRow): CustomerAdvanceRefundRecord {
  const by = actorOrNone(row.byUserId, row.byName);
  return {
    _id: row._id,
    amount: row.amount,
    at: row.at,
    method: row.method,
    accountId: row.accountId,
    ...present("accountLocationId", row.accountLocationId),
    ...present("reference", row.reference),
    reason: row.reason,
    ...(by ? { by } : {}),
    ...present("key", row.key),
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNone(row.reversedByUserId, row.reversedByName) ?? null,
    reversalReason: row.reversalReason ?? null,
  };
}

/** The receipts these rows are, with their allocations and refunds, in the rows' order. */
export async function customerReceiptsOf(rows: readonly CustomerReceiptRow[], executor: Executor = db): Promise<CustomerReceiptRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const allocations = await executor
    .select()
    .from(customerReceiptAllocations)
    .where(inArray(customerReceiptAllocations.receiptId, ids))
    .orderBy(asc(customerReceiptAllocations.receiptId), asc(customerReceiptAllocations.position));
  const refunds = await executor
    .select()
    .from(customerAdvanceRefunds)
    .where(inArray(customerAdvanceRefunds.receiptId, ids))
    .orderBy(asc(customerAdvanceRefunds.receiptId), asc(customerAdvanceRefunds.position));
  const allocationsOf = new Map<string, CustomerReceiptAllocationRecord[]>();
  for (const row of allocations) allocationsOf.set(row.receiptId, [...(allocationsOf.get(row.receiptId) ?? []), allocationRecordOf(row)]);
  const refundsOf = new Map<string, CustomerAdvanceRefundRecord[]>();
  for (const row of refunds) refundsOf.set(row.receiptId, [...(refundsOf.get(row.receiptId) ?? []), refundRecordOf(row)]);
  return rows.map((row) => ({
    _id: row._id,
    number: row.number,
    customerId: row.customerId,
    customerName: row.customerName,
    locationId: row.locationId,
    channel: row.channel,
    registerId: row.registerId ?? null,
    registerSessionId: row.registerSessionId ?? null,
    receivedAt: row.receivedAt,
    method: row.method,
    accountId: row.accountId,
    ...present("accountLocationId", row.accountLocationId),
    amount: row.amount,
    currency: row.currency,
    ...present("reference", row.reference),
    ...present("note", row.note),
    allocations: allocationsOf.get(row._id) ?? [],
    allocatedAmount: row.allocatedAmount,
    unallocatedAmount: row.unallocatedAmount,
    allocationKeys: row.allocationKeys ?? [],
    refunds: refundsOf.get(row._id) ?? [],
    refundedAmount: row.refundedAmount,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNone(row.reversedByUserId, row.reversedByName) ?? null,
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/** One receipt by id, or null. */
export async function readCustomerReceipt(id: unknown, executor: Executor = db): Promise<CustomerReceiptRecord | null> {
  const receiptId = idOrNull(id);
  if (!receiptId) return null;
  const rows = await executor.select().from(customerReceipts).where(eq(customerReceipts._id, receiptId)).limit(1);
  return (await customerReceiptsOf(rows, executor))[0] ?? null;
}

/** The receipt a caller's key recorded, or null. */
export async function readCustomerReceiptByRequestKey(requestKey: string, executor: Executor = db): Promise<CustomerReceiptRecord | null> {
  const rows = await executor.select().from(customerReceipts).where(eq(customerReceipts.requestKey, requestKey)).limit(1);
  return (await customerReceiptsOf(rows, executor))[0] ?? null;
}

export type NewCustomerReceiptRecord = Omit<CustomerReceiptRecord, "createdAt" | "updatedAt">;

/** A new receipt: its row, its allocations and refunds. */
export async function insertCustomerReceipt(tx: Tx, receipt: NewCustomerReceiptRecord): Promise<void> {
  const created = actorColumns(receipt.createdBy);
  const reversed = actorColumns(receipt.reversedBy);
  await tx.insert(customerReceipts).values({
    _id: receipt._id,
    number: receipt.number,
    customerId: receipt.customerId,
    customerName: receipt.customerName,
    locationId: receipt.locationId,
    channel: receipt.channel,
    registerId: receipt.registerId,
    registerSessionId: receipt.registerSessionId,
    receivedAt: receipt.receivedAt,
    method: receipt.method,
    accountId: receipt.accountId,
    accountLocationId: receipt.accountLocationId ?? null,
    amount: receipt.amount,
    currency: receipt.currency,
    reference: receipt.reference ?? null,
    note: receipt.note ?? null,
    allocatedAmount: receipt.allocatedAmount,
    unallocatedAmount: receipt.unallocatedAmount,
    allocationKeys: receipt.allocationKeys,
    refundedAmount: receipt.refundedAmount,
    status: receipt.status,
    reversedAt: receipt.reversedAt,
    reversedByUserId: reversed.userId,
    reversedByName: reversed.name,
    reversalReason: receipt.reversalReason,
    createdByUserId: created.userId,
    createdByName: created.name,
    requestKey: receipt.requestKey ?? null,
  });
  await appendAllocations(tx, receipt._id, receipt.allocations);
  for (const refund of receipt.refunds) await appendAdvanceRefund(tx, receipt._id, refund);
}

/** Allocations after the receipt's last one. */
export async function appendAllocations(tx: Tx, receiptId: string, allocations: readonly CustomerReceiptAllocationRecord[]): Promise<void> {
  if (allocations.length === 0) return;
  const [next] = await tx
    .select({ position: sql<number>`coalesce(max(${customerReceiptAllocations.position}) + 1, 0)`.mapWith(Number) })
    .from(customerReceiptAllocations)
    .where(eq(customerReceiptAllocations.receiptId, receiptId));
  const start = next?.position ?? 0;
  await tx.insert(customerReceiptAllocations).values(
    allocations.map((allocation, index) => {
      const by = actorColumns(allocation.by);
      return {
        _id: allocation._id,
        receiptId,
        position: start + index,
        saleId: allocation.saleId ?? null,
        openingDueId: allocation.openingDueId ?? null,
        saleNumber: allocation.saleNumber,
        locationId: allocation.locationId,
        amount: allocation.amount,
        at: allocation.at,
        batch: allocation.batch,
        byUserId: by.userId,
        byName: by.name,
      };
    }),
  );
}

/** One advance refund after the receipt's others. */
export async function appendAdvanceRefund(tx: Tx, receiptId: string, refund: CustomerAdvanceRefundRecord): Promise<void> {
  const [next] = await tx
    .select({ position: sql<number>`coalesce(max(${customerAdvanceRefunds.position}) + 1, 0)`.mapWith(Number) })
    .from(customerAdvanceRefunds)
    .where(eq(customerAdvanceRefunds.receiptId, receiptId));
  const by = actorColumns(refund.by);
  const reversed = actorColumns(refund.reversedBy);
  await tx.insert(customerAdvanceRefunds).values({
    _id: refund._id,
    receiptId,
    position: next?.position ?? 0,
    amount: refund.amount,
    at: refund.at,
    method: refund.method,
    accountId: refund.accountId,
    accountLocationId: refund.accountLocationId ?? null,
    reference: refund.reference ?? null,
    reason: refund.reason,
    byUserId: by.userId,
    byName: by.name,
    key: refund.key ?? null,
    reversedAt: refund.reversedAt,
    reversedByUserId: reversed.userId,
    reversedByName: reversed.name,
    reversalReason: refund.reversalReason,
  });
}

// ---------------------------------------------------------------------------
// Write-offs
// ---------------------------------------------------------------------------

/** The write-offs these rows are, with their lines, in the rows' order. */
export async function customerWriteOffsOf(rows: readonly CustomerWriteOffRow[], executor: Executor = db): Promise<CustomerWriteOffRecord[]> {
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(customerWriteOffLines)
    .where(inArray(customerWriteOffLines.writeOffId, rows.map((row) => row._id)))
    .orderBy(asc(customerWriteOffLines.writeOffId), asc(customerWriteOffLines.position));
  const linesOf = new Map<string, CustomerWriteOffLineRecord[]>();
  for (const line of lines) {
    linesOf.set(line.writeOffId, [
      ...(linesOf.get(line.writeOffId) ?? []),
      {
        _id: line._id,
        ...present("saleId", line.saleId),
        ...present("openingDueId", line.openingDueId),
        number: line.number,
        locationId: line.locationId,
        amount: line.amount,
      },
    ]);
  }
  return rows.map((row) => ({
    _id: row._id,
    customerId: row.customerId,
    customerName: row.customerName,
    kind: row.kind,
    receiptId: row.receiptId ?? null,
    receiptNumber: row.receiptNumber ?? null,
    writtenOffAt: row.writtenOffAt,
    lines: linesOf.get(row._id) ?? [],
    amount: row.amount,
    currency: row.currency,
    reason: row.reason,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNone(row.reversedByUserId, row.reversedByName) ?? null,
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/** One write-off by id, or null. */
export async function readCustomerWriteOff(id: unknown, executor: Executor = db): Promise<CustomerWriteOffRecord | null> {
  const writeOffId = idOrNull(id);
  if (!writeOffId) return null;
  const rows = await executor.select().from(customerWriteOffs).where(eq(customerWriteOffs._id, writeOffId)).limit(1);
  return (await customerWriteOffsOf(rows, executor))[0] ?? null;
}

/** The write-off a caller's key recorded, or null. */
export async function readCustomerWriteOffByRequestKey(requestKey: string, executor: Executor = db): Promise<CustomerWriteOffRecord | null> {
  const rows = await executor.select().from(customerWriteOffs).where(eq(customerWriteOffs.requestKey, requestKey)).limit(1);
  return (await customerWriteOffsOf(rows, executor))[0] ?? null;
}

export type NewCustomerWriteOffRecord = Omit<CustomerWriteOffRecord, "createdAt" | "updatedAt">;

/** A new write-off: its row and its lines. */
export async function insertCustomerWriteOff(tx: Tx, writeOff: NewCustomerWriteOffRecord): Promise<void> {
  const created = actorColumns(writeOff.createdBy);
  const reversed = actorColumns(writeOff.reversedBy);
  await tx.insert(customerWriteOffs).values({
    _id: writeOff._id,
    customerId: writeOff.customerId,
    customerName: writeOff.customerName,
    kind: writeOff.kind,
    receiptId: writeOff.receiptId,
    receiptNumber: writeOff.receiptNumber,
    writtenOffAt: writeOff.writtenOffAt,
    amount: writeOff.amount,
    currency: writeOff.currency,
    reason: writeOff.reason,
    status: writeOff.status,
    reversedAt: writeOff.reversedAt,
    reversedByUserId: reversed.userId,
    reversedByName: reversed.name,
    reversalReason: writeOff.reversalReason,
    createdByUserId: created.userId,
    createdByName: created.name,
    requestKey: writeOff.requestKey ?? null,
  });
  if (writeOff.lines.length > 0) {
    await tx.insert(customerWriteOffLines).values(
      writeOff.lines.map((line, position) => ({
        _id: line._id,
        writeOffId: writeOff._id,
        position,
        saleId: line.saleId ?? null,
        openingDueId: line.openingDueId ?? null,
        number: line.number,
        locationId: line.locationId,
        amount: line.amount,
      })),
    );
  }
}
