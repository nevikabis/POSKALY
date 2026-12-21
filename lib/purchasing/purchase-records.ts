import "server-only";

import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, AnyPgTable } from "drizzle-orm/pg-core";
import type { PostedStatus } from "@/lib/accounting/money-methods";
import { idOf } from "@/lib/inventory/stock-db";
import { db } from "@/lib/pg/client";
import {
  goodsReceiptLines,
  goodsReceipts,
  purchaseOrderLines,
  purchaseOrders,
  purchaseReturnApplications,
  purchaseReturnBilledParts,
  purchaseReturnLines,
  purchaseReturnRefunds,
  purchaseReturns,
  supplierBillCredits,
  supplierBillGoodsReceipts,
  supplierBillLines,
  supplierBillPayments,
  supplierBills,
  supplierPaymentAllocations,
  supplierPaymentRefunds,
  supplierPayments,
  type PurchaseOrderEventEntry,
  type PurchaseTaxComponent,
  type PurchaseTaxSnapshot,
} from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
// Posmic CG-37 (D-490): a line entered in a pack keeps it beside its base-unit figures.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { linePackFromRow } from "@/lib/pack-units/pack-unit-lines";
import type {
  GoodsReceiptBillingStatus,
  PurchaseOrderEventType,
  PurchaseOrderStatus,
  PurchaseReturnReason,
  SupplierBillKind,
  SupplierBillLineKind,
  SupplierBillStatus,
} from "@/lib/purchasing/purchase-statuses";

/**
 * The purchasing documents as the services read and write them: each
 * PostgreSQL row with its child rows, in the shape a lean MongoDB read gave
 * the document (models/purchase-order.model.ts, goods-receipt.model.ts,
 * supplier-bill.model.ts, supplier-payment.model.ts,
 * purchase-return.model.ts), so the rules (bill-rules.ts, po-rules.ts,
 * return-rules.ts) and the views read the same fields as before:
 *
 * - every id is its 24-hex string;
 * - a child table's rows are the array again, in `position` order;
 * - an actor's two columns are the `{ userId, name }` sub-document again,
 *   and a line's unit columns the `{ name, symbol, decimals }` one;
 * - a column left NULL is a field never set, so it is left out, except where
 *   the schema defaulted the field to null (said on each field).
 *
 * The tables are lib/pg/schema/stock.ts's. Accounting reads them too
 * (journal planners, balance caches, the reconcile, Wave 4C T4.7); these
 * types are the shapes it may take.
 */

// ---------------------------------------------------------------------------
// Shared sub-documents
// ---------------------------------------------------------------------------

/** Who did it (models/purchase-schemas.ts `IPurchaseActor`). */
export interface PurchaseActorRecord {
  userId?: string;
  name?: string;
}

/** The unit a line is counted in, as it was then. */
export interface PurchaseUnitRecord {
  name: string;
  symbol: string;
  /** How many decimals a quantity may have (0 = whole units). */
  decimals: number;
}

export type { PurchaseTaxComponent, PurchaseTaxSnapshot };

/** Money a supplier paid back (models/purchase-schemas.ts `ISupplierRefund`): under a payment or a return. */
export interface SupplierRefundRecord {
  _id: string;
  amount: number;
  at: Date;
  accountId: string;
  /** The branch whose cash `accountId` is; none = the document's branch. */
  accountLocationId?: string | null;
  method?: string;
  reference?: string;
  note?: string;
  by?: PurchaseActorRecord;
  key?: string;
}

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export interface PurchaseOrderLineRecord {
  _id: string;
  productId: string;
  /** Null for a product without variants. */
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  unit: PurchaseUnitRecord;
  quantity: number;
  unitCost: number;
  tax: PurchaseTaxSnapshot;
  receivedQuantity: number;
  /** Posmic CG-37 (D-490): entered in a pack (`quantity` and the per-unit figures stay the base unit's); absent: the base unit. */
  pack?: LinePack;
}

export interface PurchaseOrderEventRecord {
  _id: string;
  type: PurchaseOrderEventType;
  at: Date;
  actor?: PurchaseActorRecord;
  note?: string;
  goodsReceiptId?: string;
  goodsReceiptNumber?: string;
}

export interface PurchaseOrderRecord {
  _id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  locationId: string;
  status: PurchaseOrderStatus;
  orderDate: Date;
  expectedDate?: Date;
  pricesIncludeTax: boolean;
  currency: string;
  lines: PurchaseOrderLineRecord[];
  subtotal: number;
  taxTotal: number;
  total: number;
  supplierReference?: string;
  note?: string;
  /** `{}` when nobody was recorded (the schema's default). */
  createdBy: PurchaseActorRecord;
  sentAt?: Date;
  sentBy?: PurchaseActorRecord;
  closedAt?: Date;
  cancelledAt?: Date;
  events: PurchaseOrderEventRecord[];
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Goods receipts
// ---------------------------------------------------------------------------

export interface GoodsReceiptLineRecord {
  _id: string;
  /** Absent on a receipt without an order. */
  purchaseOrderLineId?: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  unit: PurchaseUnitRecord;
  quantity: number;
  /** Net of tax, per unit. */
  unitCost: number;
  /** Null when none (the schema's default). */
  taxGroupId?: string | null;
  billedQuantity: number;
  returnedQuantity: number;
  batchNumber?: string;
  /** Null when none (the schema's default). */
  expiryDate?: string | null;
  /** The day the batch was made (MFG); null when not known. */
  manufacturedDate?: string | null;
  reversedUnitCost?: number;
  /** Posmic CG-37 (D-490): entered in a pack (`quantity` and the per-unit figures stay the base unit's); absent: the base unit. */
  pack?: LinePack;
}

export interface GoodsReceiptRecord {
  _id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  locationId: string;
  /** Null without an order (the schema's default). */
  purchaseOrderId?: string | null;
  purchaseOrderNumber?: string;
  receivedAt: Date;
  currency: string;
  lines: GoodsReceiptLineRecord[];
  totalValue: number;
  billingStatus: GoodsReceiptBillingStatus;
  supplierReference?: string;
  note?: string;
  createdBy: PurchaseActorRecord;
  status?: PostedStatus;
  /** These four are null until reversed (the schema's defaults). */
  reversedAt?: Date | null;
  reversedBy?: PurchaseActorRecord | null;
  reversalReason?: string | null;
  reversedStockValue?: number | null;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Supplier bills
// ---------------------------------------------------------------------------

export interface SupplierBillLineRecord {
  _id: string;
  kind: SupplierBillLineKind;
  goodsReceiptId?: string;
  goodsReceiptLineId?: string;
  goodsReceiptNumber?: string;
  productId?: string;
  /** Null on a charge and on a product without variants (the schema's default). */
  variantId?: string | null;
  description: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  receivedUnitCost?: number;
  tax: PurchaseTaxSnapshot;
  taxable: number;
  taxAmount: number;
  total: number;
  variance?: number;
  creditedQuantity: number;
  creditedTaxable: number;
  creditedTax: number;
  /** Posmic CG-37 (D-490): entered in a pack (`quantity` and the per-unit figures stay the base unit's); absent: the base unit. */
  pack?: LinePack;
}

export interface SupplierBillPaymentRecord {
  paymentId: string;
  paymentNumber: string;
  amount: number;
  at: Date;
  /** Null until the payment is reversed (the schema's default). */
  reversedAt?: Date | null;
}

export interface SupplierBillCreditRecord {
  purchaseReturnId: string;
  purchaseReturnNumber: string;
  amount: number;
  at: Date;
}

export interface SupplierBillRecord {
  _id: string;
  number: string;
  kind: SupplierBillKind;
  supplierId: string;
  supplierName: string;
  locationId: string;
  supplierReference?: string;
  supplierReferenceKey?: string;
  billDate: Date;
  dueDate: Date;
  pricesIncludeTax: boolean;
  /** G17: the business accounts for the tax; `total` (what the supplier is owed) leaves it out. */
  reverseCharge?: boolean;
  currency: string;
  /** The receipts it bills, oldest first. */
  goodsReceiptIds: string[];
  lines: SupplierBillLineRecord[];
  subtotal: number;
  taxTotal: number;
  total: number;
  byRate: PurchaseTaxComponent[];
  varianceTotal: number;
  paidAmount: number;
  creditedAmount: number;
  dueAmount: number;
  status: SupplierBillStatus;
  payments: SupplierBillPaymentRecord[];
  credits: SupplierBillCreditRecord[];
  note?: string;
  createdBy: PurchaseActorRecord;
  /** These three are null until voided (the schema's defaults). */
  voidedAt?: Date | null;
  voidedBy?: PurchaseActorRecord | null;
  voidReason?: string | null;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Supplier payments
// ---------------------------------------------------------------------------

export interface SupplierPaymentAllocationRecord {
  _id: string;
  /** The bill it pays; absent when it pays an opening due instead. */
  billId?: string | null;
  openingDueId?: string | null;
  billNumber: string;
  /** The bill's (or opening due's) branch; null when not recorded (the schema's default). */
  locationId?: string | null;
  amount: number;
  at: Date;
  batch?: string;
  by?: PurchaseActorRecord;
}

export interface SupplierPaymentRecord {
  _id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  locationId: string;
  paidAt: Date;
  /** What the payment settles: the money paid plus any tax withheld (G16). */
  amount: number;
  /** G16: held back for the tax office; the account paid `amount − withheldAmount`. */
  withheldAmount?: number;
  /** G16: the withholding rate it was worked from, as it stood. */
  withholding?: { rateId: string | null; name: string; rate: number | null };
  currency: string;
  method?: string;
  /** Null on a payment made before G2 (the schema's default). */
  accountId?: string | null;
  accountLocationId?: string | null;
  reference?: string;
  note?: string;
  allocations: SupplierPaymentAllocationRecord[];
  allocatedAmount: number;
  unallocatedAmount: number;
  refunds: SupplierRefundRecord[];
  refundedAmount: number;
  allocationKeys: string[];
  status?: PostedStatus;
  /** These three are null until reversed (the schema's defaults). */
  reversedAt?: Date | null;
  reversedBy?: PurchaseActorRecord | null;
  reversalReason?: string | null;
  createdBy: PurchaseActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Purchase returns
// ---------------------------------------------------------------------------

export interface PurchaseReturnBilledPartRecord {
  billId: string;
  billNumber: string;
  billLineId: string;
  quantity: number;
  unitTaxable: number;
  taxable: number;
  tax: number;
  total: number;
}

export interface PurchaseReturnLineRecord {
  _id: string;
  goodsReceiptLineId: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  unit: PurchaseUnitRecord;
  quantity: number;
  unitCost: number;
  stockUnitCost?: number;
  fromUnbilledQuantity: number;
  fromBilledQuantity: number;
  unbilledValue: number;
  billed: PurchaseReturnBilledPartRecord[];
  /** Posmic CG-37 (D-490): entered in a pack (`quantity` and the per-unit figures stay the base unit's); absent: the base unit. */
  pack?: LinePack;
}

export interface PurchaseReturnApplicationRecord {
  billId: string;
  billNumber: string;
  amount: number;
  /** Absent: taken with the return itself. */
  at?: Date;
  batch?: string;
  /** Null when not recorded (the schema's default). */
  locationId?: string | null;
  by?: PurchaseActorRecord;
}

export interface PurchaseReturnRecord {
  _id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  locationId: string;
  goodsReceiptId: string;
  goodsReceiptNumber: string;
  returnedAt: Date;
  reason: PurchaseReturnReason;
  currency: string;
  lines: PurchaseReturnLineRecord[];
  totalValue: number;
  unbilledValue: number;
  billedTaxable: number;
  billedTax: number;
  /** G17: the part of `billedTax` reverse-charge bills carried. */
  reverseChargeTax?: number;
  payableCredit: number;
  appliedToBills: PurchaseReturnApplicationRecord[];
  unappliedCredit: number;
  refunds: SupplierRefundRecord[];
  refundedAmount: number;
  creditKeys: string[];
  note?: string;
  createdBy: PurchaseActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Row ⇄ record
// ---------------------------------------------------------------------------

/** `{ [key]: value }` when the column holds something, `{}` for NULL: a field never set. */
function present<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/** An actor sub-document with a default of `{}` (`createdBy`). */
export function actorRecord(userId: string | null, name: string | null): PurchaseActorRecord {
  return { ...present("userId", userId), ...present("name", name) };
}

/** An actor sub-document with no default: absent (or `none`) when nobody was recorded. */
function optionalActor<N extends null | undefined>(userId: string | null, name: string | null, none: N): PurchaseActorRecord | N {
  return userId === null && name === null ? none : actorRecord(userId, name);
}

/** An actor as its two columns: a user id stored lower case, the name as given. */
export function actorColumns(actor: PurchaseActorRecord | null | undefined): { userId: string | null; name: string | null } {
  return { userId: actor?.userId ? idOf(actor.userId) : null, name: actor?.name ?? null };
}

function unitOf(row: { unitName: string; unitSymbol: string; unitDecimals: number }): PurchaseUnitRecord {
  return { name: row.unitName, symbol: row.unitSymbol, decimals: Number(row.unitDecimals) };
}

/** Posmic CG-37 (D-490): a line's pack, when it was entered in one. */
function packOf(row: Parameters<typeof linePackFromRow>[0]): { pack?: LinePack } {
  const pack = linePackFromRow(row);
  return pack ? { pack } : {};
}

/** A unit sub-document as its three columns; the schema's defaults where it has none. */
export function unitColumns(unit: Partial<PurchaseUnitRecord> | null | undefined) {
  return { unitName: unit?.name ?? "Piece", unitSymbol: unit?.symbol ?? "pc", unitDecimals: unit?.decimals ?? 0 };
}

/** A refund row as the sub-document. */
function refundRecord(row: typeof supplierPaymentRefunds.$inferSelect | typeof purchaseReturnRefunds.$inferSelect): SupplierRefundRecord {
  return {
    _id: row._id,
    amount: row.amount,
    at: row.at,
    accountId: row.accountId,
    ...present("accountLocationId", row.accountLocationId),
    ...present("method", row.method),
    ...present("reference", row.reference),
    ...present("note", row.note),
    ...present("by", optionalActor(row.byUserId, row.byName, undefined)),
    ...present("key", row.key),
  };
}

/** A refund sub-document as the columns both refund tables share. */
export function refundColumns(refund: SupplierRefundRecord) {
  const by = actorColumns(refund.by);
  return {
    _id: refund._id,
    amount: refund.amount,
    at: refund.at,
    accountId: idOf(refund.accountId),
    accountLocationId: refund.accountLocationId ? idOf(refund.accountLocationId) : null,
    method: refund.method ?? null,
    reference: refund.reference ?? null,
    note: refund.note ?? null,
    byUserId: by.userId,
    byName: by.name,
    key: refund.key ?? null,
  };
}

/** A purchase order's history entry as JSONB keeps it (a date as its ISO string). */
export function orderEventEntry(event: PurchaseOrderEventRecord): PurchaseOrderEventEntry {
  return {
    _id: event._id,
    type: event.type,
    at: event.at.toISOString(),
    ...(event.actor ? { actor: { ...present("userId", event.actor.userId ? idOf(event.actor.userId) : null), ...present("name", event.actor.name) } } : {}),
    ...present("note", event.note),
    ...present("goodsReceiptId", event.goodsReceiptId ? idOf(event.goodsReceiptId) : null),
    ...present("goodsReceiptNumber", event.goodsReceiptNumber),
  };
}

function orderEventRecord(entry: PurchaseOrderEventEntry): PurchaseOrderEventRecord {
  return {
    _id: entry._id,
    type: entry.type,
    at: new Date(entry.at),
    ...present("actor", entry.actor),
    ...present("note", entry.note),
    ...present("goodsReceiptId", entry.goodsReceiptId),
    ...present("goodsReceiptNumber", entry.goodsReceiptNumber),
  };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** How a list of documents is read: its condition, order and page, or a lock for a unit of work. */
export interface RecordQuery {
  orderBy?: SQL[];
  limit?: number;
  offset?: number;
  /** `for update`: the rows stay this unit's until it ends. */
  lock?: boolean;
}

/** Child reads side by side on the pool; one after another in a transaction, whose one connection runs a query at a time. */
async function inTurn<T extends readonly unknown[]>(executor: Executor, reads: { [K in keyof T]: () => Promise<T[K]> }): Promise<T> {
  if (executor === db) return (await Promise.all(reads.map((read) => read()))) as unknown as T;
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as unknown as T;
}

/** Rows grouped by their parent's id, each group in the order the query gave. */
function byParent<R>(rows: readonly R[], parentOf: (row: R) => string): Map<string, R[]> {
  const groups = new Map<string, R[]>();
  for (const row of rows) {
    const key = parentOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

type DocumentTable = typeof purchaseOrders | typeof goodsReceipts | typeof supplierBills | typeof supplierPayments | typeof purchaseReturns;

/** A document table's rows, as `query` asks. */
async function parents<T extends { _id: string }>(executor: Executor, table: DocumentTable, where: SQL | undefined, query: RecordQuery): Promise<T[]> {
  // One builder for the five tables: the rows come back as the caller's row type.
  let statement = executor
    .select()
    .from(table as typeof purchaseOrders)
    .where(where)
    .$dynamic();
  if (query.orderBy?.length) statement = statement.orderBy(...query.orderBy);
  if (query.limit !== undefined) statement = statement.limit(query.limit);
  if (query.offset) statement = statement.offset(query.offset);
  if (query.lock) statement = statement.for("update");
  return (await statement) as unknown as T[];
}

type OrderRow = typeof purchaseOrders.$inferSelect;
type OrderLineRow = typeof purchaseOrderLines.$inferSelect;

export function purchaseOrderLineRecord(row: OrderLineRow): PurchaseOrderLineRecord {
  return {
    _id: row._id,
    productId: row.productId,
    variantId: row.variantId,
    productName: row.productName,
    ...present("variantName", row.variantName),
    ...present("sku", row.sku),
    unit: unitOf(row),
    quantity: row.quantity,
    unitCost: row.unitCost,
    tax: row.tax,
    receivedQuantity: row.receivedQuantity,
    ...packOf(row),
  };
}

function purchaseOrderRecord(row: OrderRow, lines: readonly OrderLineRow[]): PurchaseOrderRecord {
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    locationId: row.locationId,
    status: row.status,
    orderDate: row.orderDate,
    ...present("expectedDate", row.expectedDate),
    pricesIncludeTax: row.pricesIncludeTax,
    currency: row.currency,
    lines: lines.map(purchaseOrderLineRecord),
    subtotal: row.subtotal,
    taxTotal: row.taxTotal,
    total: row.total,
    ...present("supplierReference", row.supplierReference),
    ...present("note", row.note),
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("sentAt", row.sentAt),
    ...present("sentBy", optionalActor(row.sentByUserId, row.sentByName, undefined)),
    ...present("closedAt", row.closedAt),
    ...present("cancelledAt", row.cancelledAt),
    events: (row.events ?? []).map(orderEventRecord),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Purchase orders with their lines. */
export async function readPurchaseOrders(executor: Executor, where: SQL | undefined, query: RecordQuery = {}): Promise<PurchaseOrderRecord[]> {
  const rows = await parents<OrderRow>(executor, purchaseOrders, where, query);
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(purchaseOrderLines)
    .where(inArray(purchaseOrderLines.purchaseOrderId, rows.map((row) => row._id)))
    .orderBy(asc(purchaseOrderLines.purchaseOrderId), asc(purchaseOrderLines.position));
  const linesOf = byParent(lines, (line) => line.purchaseOrderId);
  return rows.map((row) => purchaseOrderRecord(row, linesOf.get(row._id) ?? []));
}

type ReceiptRow = typeof goodsReceipts.$inferSelect;
type ReceiptLineRow = typeof goodsReceiptLines.$inferSelect;

export function goodsReceiptLineRecord(row: ReceiptLineRow): GoodsReceiptLineRecord {
  return {
    _id: row._id,
    ...present("purchaseOrderLineId", row.purchaseOrderLineId),
    productId: row.productId,
    variantId: row.variantId,
    productName: row.productName,
    ...present("variantName", row.variantName),
    ...present("sku", row.sku),
    unit: unitOf(row),
    quantity: row.quantity,
    unitCost: row.unitCost,
    taxGroupId: row.taxGroupId,
    billedQuantity: row.billedQuantity,
    returnedQuantity: row.returnedQuantity,
    ...present("batchNumber", row.batchNumber),
    expiryDate: row.expiryDate,
    manufacturedDate: row.manufacturedDate,
    ...present("reversedUnitCost", row.reversedUnitCost),
    ...packOf(row),
  };
}

function goodsReceiptRecord(row: ReceiptRow, lines: readonly ReceiptLineRow[]): GoodsReceiptRecord {
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    locationId: row.locationId,
    purchaseOrderId: row.purchaseOrderId,
    ...present("purchaseOrderNumber", row.purchaseOrderNumber),
    receivedAt: row.receivedAt,
    currency: row.currency,
    lines: lines.map(goodsReceiptLineRecord),
    totalValue: row.totalValue,
    billingStatus: row.billingStatus,
    ...present("supplierReference", row.supplierReference),
    ...present("note", row.note),
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    status: row.status,
    reversedAt: row.reversedAt,
    reversedBy: optionalActor(row.reversedByUserId, row.reversedByName, null),
    reversalReason: row.reversalReason,
    reversedStockValue: row.reversedStockValue,
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Goods receipts with their lines. */
export async function readGoodsReceipts(executor: Executor, where: SQL | undefined, query: RecordQuery = {}): Promise<GoodsReceiptRecord[]> {
  const rows = await parents<ReceiptRow>(executor, goodsReceipts, where, query);
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(goodsReceiptLines)
    .where(inArray(goodsReceiptLines.goodsReceiptId, rows.map((row) => row._id)))
    .orderBy(asc(goodsReceiptLines.goodsReceiptId), asc(goodsReceiptLines.position));
  const linesOf = byParent(lines, (line) => line.goodsReceiptId);
  return rows.map((row) => goodsReceiptRecord(row, linesOf.get(row._id) ?? []));
}

type BillRow = typeof supplierBills.$inferSelect;
type BillLineRow = typeof supplierBillLines.$inferSelect;

function supplierBillLineRecord(row: BillLineRow): SupplierBillLineRecord {
  return {
    _id: row._id,
    kind: row.kind,
    ...present("goodsReceiptId", row.goodsReceiptId),
    ...present("goodsReceiptLineId", row.goodsReceiptLineId),
    ...present("goodsReceiptNumber", row.goodsReceiptNumber),
    ...present("productId", row.productId),
    variantId: row.variantId,
    description: row.description,
    ...present("sku", row.sku),
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    ...present("receivedUnitCost", row.receivedUnitCost),
    tax: row.tax,
    taxable: row.taxable,
    taxAmount: row.taxAmount,
    total: row.total,
    ...present("variance", row.variance),
    creditedQuantity: row.creditedQuantity,
    creditedTaxable: row.creditedTaxable,
    creditedTax: row.creditedTax,
    ...packOf(row),
  };
}

/** Supplier bills with their lines, payments, credits and receipts. */
export async function readSupplierBills(executor: Executor, where: SQL | undefined, query: RecordQuery = {}): Promise<SupplierBillRecord[]> {
  const rows = await parents<BillRow>(executor, supplierBills, where, query);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [lines, payments, credits, receipts] = await inTurn<
    [BillLineRow[], Array<typeof supplierBillPayments.$inferSelect>, Array<typeof supplierBillCredits.$inferSelect>, Array<{ billId: string; receiptId: string }>]
  >(executor, [
    () => executor.select().from(supplierBillLines).where(inArray(supplierBillLines.supplierBillId, ids)).orderBy(asc(supplierBillLines.supplierBillId), asc(supplierBillLines.position)),
    () =>
      executor.select().from(supplierBillPayments).where(inArray(supplierBillPayments.supplierBillId, ids)).orderBy(asc(supplierBillPayments.supplierBillId), asc(supplierBillPayments.position)),
    () =>
      executor.select().from(supplierBillCredits).where(inArray(supplierBillCredits.supplierBillId, ids)).orderBy(asc(supplierBillCredits.supplierBillId), asc(supplierBillCredits.position)),
    () =>
      executor
        .select({ billId: supplierBillGoodsReceipts.supplierBillId, receiptId: supplierBillGoodsReceipts.goodsReceiptId })
        .from(supplierBillGoodsReceipts)
        .innerJoin(goodsReceipts, eq(goodsReceipts._id, supplierBillGoodsReceipts.goodsReceiptId))
        .where(inArray(supplierBillGoodsReceipts.supplierBillId, ids))
        .orderBy(asc(supplierBillGoodsReceipts.supplierBillId), asc(goodsReceipts.receivedAt), asc(goodsReceipts._id)),
  ]);
  const linesOf = byParent(lines, (row) => row.supplierBillId);
  const paymentsOf = byParent(payments, (row) => row.supplierBillId);
  const creditsOf = byParent(credits, (row) => row.supplierBillId);
  const receiptsOf = byParent(receipts, (row) => row.billId);
  return rows.map(
    (row): SupplierBillRecord => ({
      _id: row._id,
      number: row.number,
      kind: row.kind,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      locationId: row.locationId,
      ...present("supplierReference", row.supplierReference),
      ...present("supplierReferenceKey", row.supplierReferenceKey),
      billDate: row.billDate,
      dueDate: row.dueDate,
      pricesIncludeTax: row.pricesIncludeTax,
      ...(row.reverseCharge ? { reverseCharge: true } : {}),
      currency: row.currency,
      goodsReceiptIds: (receiptsOf.get(row._id) ?? []).map((entry) => entry.receiptId),
      lines: (linesOf.get(row._id) ?? []).map(supplierBillLineRecord),
      subtotal: row.subtotal,
      taxTotal: row.taxTotal,
      total: row.total,
      byRate: row.byRate ?? [],
      varianceTotal: row.varianceTotal,
      paidAmount: row.paidAmount,
      creditedAmount: row.creditedAmount,
      dueAmount: row.dueAmount,
      status: row.status,
      payments: (paymentsOf.get(row._id) ?? []).map((entry) => ({
        paymentId: entry.paymentId,
        paymentNumber: entry.paymentNumber,
        amount: entry.amount,
        at: entry.at,
        reversedAt: entry.reversedAt,
      })),
      credits: (creditsOf.get(row._id) ?? []).map((entry) => ({
        purchaseReturnId: entry.purchaseReturnId,
        purchaseReturnNumber: entry.purchaseReturnNumber,
        amount: entry.amount,
        at: entry.at,
      })),
      ...present("note", row.note),
      createdBy: actorRecord(row.createdByUserId, row.createdByName),
      voidedAt: row.voidedAt,
      voidedBy: optionalActor(row.voidedByUserId, row.voidedByName, null),
      voidReason: row.voidReason,
      ...present("requestKey", row.requestKey),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

type PaymentRow = typeof supplierPayments.$inferSelect;

/** Supplier payments with their allocations and refunds. */
export async function readSupplierPayments(executor: Executor, where: SQL | undefined, query: RecordQuery = {}): Promise<SupplierPaymentRecord[]> {
  const rows = await parents<PaymentRow>(executor, supplierPayments, where, query);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [allocations, refunds] = await inTurn<[Array<typeof supplierPaymentAllocations.$inferSelect>, Array<typeof supplierPaymentRefunds.$inferSelect>]>(executor, [
    () =>
      executor
        .select()
        .from(supplierPaymentAllocations)
        .where(inArray(supplierPaymentAllocations.supplierPaymentId, ids))
        .orderBy(asc(supplierPaymentAllocations.supplierPaymentId), asc(supplierPaymentAllocations.position)),
    () =>
      executor
        .select()
        .from(supplierPaymentRefunds)
        .where(inArray(supplierPaymentRefunds.supplierPaymentId, ids))
        .orderBy(asc(supplierPaymentRefunds.supplierPaymentId), asc(supplierPaymentRefunds.position)),
  ]);
  const allocationsOf = byParent(allocations, (row) => row.supplierPaymentId);
  const refundsOf = byParent(refunds, (row) => row.supplierPaymentId);
  return rows.map(
    (row): SupplierPaymentRecord => ({
      _id: row._id,
      number: row.number,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      locationId: row.locationId,
      paidAt: row.paidAt,
      amount: row.amount,
      ...(row.withheldAmount ? { withheldAmount: row.withheldAmount } : {}),
      ...(row.withholdingName ? { withholding: { rateId: row.withholdingRateId ?? null, name: row.withholdingName, rate: row.withholdingRate ?? null } } : {}),
      currency: row.currency,
      ...present("method", row.method),
      accountId: row.accountId,
      ...present("accountLocationId", row.accountLocationId),
      ...present("reference", row.reference),
      ...present("note", row.note),
      allocations: (allocationsOf.get(row._id) ?? []).map((entry) => ({
        _id: entry._id,
        ...present("billId", entry.billId),
        ...present("openingDueId", entry.openingDueId),
        billNumber: entry.billNumber,
        locationId: entry.locationId,
        amount: entry.amount,
        at: entry.at,
        ...present("batch", entry.batch),
        ...present("by", optionalActor(entry.byUserId, entry.byName, undefined)),
      })),
      allocatedAmount: row.allocatedAmount,
      unallocatedAmount: row.unallocatedAmount,
      refunds: (refundsOf.get(row._id) ?? []).map(refundRecord),
      refundedAmount: row.refundedAmount,
      allocationKeys: row.allocationKeys ?? [],
      status: row.status,
      reversedAt: row.reversedAt,
      reversedBy: optionalActor(row.reversedByUserId, row.reversedByName, null),
      reversalReason: row.reversalReason,
      createdBy: actorRecord(row.createdByUserId, row.createdByName),
      ...present("requestKey", row.requestKey),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

type ReturnRow = typeof purchaseReturns.$inferSelect;
type ReturnLineRow = typeof purchaseReturnLines.$inferSelect;

/** Purchase returns with their lines (and each line's billed parts), applications and refunds. */
export async function readPurchaseReturns(executor: Executor, where: SQL | undefined, query: RecordQuery = {}): Promise<PurchaseReturnRecord[]> {
  const rows = await parents<ReturnRow>(executor, purchaseReturns, where, query);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [lines, applications, refunds] = await inTurn<
    [ReturnLineRow[], Array<typeof purchaseReturnApplications.$inferSelect>, Array<typeof purchaseReturnRefunds.$inferSelect>]
  >(executor, [
    () =>
      executor.select().from(purchaseReturnLines).where(inArray(purchaseReturnLines.purchaseReturnId, ids)).orderBy(asc(purchaseReturnLines.purchaseReturnId), asc(purchaseReturnLines.position)),
    () =>
      executor
        .select()
        .from(purchaseReturnApplications)
        .where(inArray(purchaseReturnApplications.purchaseReturnId, ids))
        .orderBy(asc(purchaseReturnApplications.purchaseReturnId), asc(purchaseReturnApplications.position)),
    () =>
      executor.select().from(purchaseReturnRefunds).where(inArray(purchaseReturnRefunds.purchaseReturnId, ids)).orderBy(asc(purchaseReturnRefunds.purchaseReturnId), asc(purchaseReturnRefunds.position)),
  ]);
  const parts = lines.length
    ? await executor
        .select()
        .from(purchaseReturnBilledParts)
        .where(inArray(purchaseReturnBilledParts.purchaseReturnLineId, lines.map((line) => line._id)))
        .orderBy(asc(purchaseReturnBilledParts.purchaseReturnLineId), asc(purchaseReturnBilledParts.position))
    : [];
  const linesOf = byParent(lines, (row) => row.purchaseReturnId);
  const partsOf = byParent(parts, (row) => row.purchaseReturnLineId);
  const applicationsOf = byParent(applications, (row) => row.purchaseReturnId);
  const refundsOf = byParent(refunds, (row) => row.purchaseReturnId);
  return rows.map(
    (row): PurchaseReturnRecord => ({
      _id: row._id,
      number: row.number,
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      locationId: row.locationId,
      goodsReceiptId: row.goodsReceiptId,
      goodsReceiptNumber: row.goodsReceiptNumber,
      returnedAt: row.returnedAt,
      reason: row.reason,
      currency: row.currency,
      lines: (linesOf.get(row._id) ?? []).map(
        (line): PurchaseReturnLineRecord => ({
          _id: line._id,
          goodsReceiptLineId: line.goodsReceiptLineId,
          productId: line.productId,
          variantId: line.variantId,
          productName: line.productName,
          ...present("variantName", line.variantName),
          ...present("sku", line.sku),
          unit: unitOf(line),
          quantity: line.quantity,
          unitCost: line.unitCost,
          ...present("stockUnitCost", line.stockUnitCost),
          fromUnbilledQuantity: line.fromUnbilledQuantity,
          fromBilledQuantity: line.fromBilledQuantity,
          unbilledValue: line.unbilledValue,
          billed: (partsOf.get(line._id) ?? []).map((part) => ({
            billId: part.billId,
            billNumber: part.billNumber,
            billLineId: part.billLineId,
            quantity: part.quantity,
            unitTaxable: part.unitTaxable,
            taxable: part.taxable,
            tax: part.tax,
            total: part.total,
          })),
          ...packOf(line),
        }),
      ),
      totalValue: row.totalValue,
      unbilledValue: row.unbilledValue,
      billedTaxable: row.billedTaxable,
      billedTax: row.billedTax,
      ...(row.reverseChargeTax ? { reverseChargeTax: row.reverseChargeTax } : {}),
      payableCredit: row.payableCredit,
      appliedToBills: (applicationsOf.get(row._id) ?? []).map((entry) => ({
        billId: entry.billId,
        billNumber: entry.billNumber,
        amount: entry.amount,
        ...present("at", entry.at),
        ...present("batch", entry.batch),
        locationId: entry.locationId,
        ...present("by", optionalActor(entry.byUserId, entry.byName, undefined)),
      })),
      unappliedCredit: row.unappliedCredit,
      refunds: (refundsOf.get(row._id) ?? []).map(refundRecord),
      refundedAmount: row.refundedAmount,
      creditKeys: row.creditKeys ?? [],
      ...present("note", row.note),
      createdBy: actorRecord(row.createdByUserId, row.createdByName),
      ...present("requestKey", row.requestKey),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

// ---------------------------------------------------------------------------
// Writing children
// ---------------------------------------------------------------------------

/**
 * The next `position` under a parent: a child row appended to the array, as
 * `$push` did. The caller has already updated the parent's row in its unit
 * of work, so a concurrent append to the same parent waits for it (or runs
 * again) instead of taking the same place.
 */
export function nextPosition(table: AnyPgTable, position: AnyPgColumn, parent: AnyPgColumn, parentId: string): SQL<number> {
  return sql<number>`(select coalesce(max(${position}), -1) + 1 from ${table} where ${parent} = ${parentId})`;
}

// ---------------------------------------------------------------------------
// One document by id
// ---------------------------------------------------------------------------

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

/** A purchase order by id; `lock` holds its row for the caller's unit of work. */
export async function readPurchaseOrder(id: string, executor: Executor = db, lock = false): Promise<PurchaseOrderRecord | null> {
  return one(await readPurchaseOrders(executor, inArray(purchaseOrders._id, [idOf(id)]), { lock }));
}

export async function readGoodsReceipt(id: string, executor: Executor = db, lock = false): Promise<GoodsReceiptRecord | null> {
  return one(await readGoodsReceipts(executor, inArray(goodsReceipts._id, [idOf(id)]), { lock }));
}

export async function readSupplierBill(id: string, executor: Executor = db, lock = false): Promise<SupplierBillRecord | null> {
  return one(await readSupplierBills(executor, inArray(supplierBills._id, [idOf(id)]), { lock }));
}

export async function readSupplierPayment(id: string, executor: Executor = db, lock = false): Promise<SupplierPaymentRecord | null> {
  return one(await readSupplierPayments(executor, inArray(supplierPayments._id, [idOf(id)]), { lock }));
}

export async function readPurchaseReturn(id: string, executor: Executor = db, lock = false): Promise<PurchaseReturnRecord | null> {
  return one(await readPurchaseReturns(executor, inArray(purchaseReturns._id, [idOf(id)]), { lock }));
}
