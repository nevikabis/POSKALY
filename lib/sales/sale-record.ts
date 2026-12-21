import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { idOrNull } from "@/lib/accounting/books-db";
import { db } from "@/lib/pg/client";
import {
  saleCombos,
  saleLineBatches,
  saleLines,
  saleLineTaxes,
  saleReturnBalanceRefunds,
  saleReturnExchangeSettlements,
  saleReturnLineBatches,
  saleReturnLines,
  saleReturns,
  sales,
  saleTenders,
  type SaleLineModifierJson,
} from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { ProductKind } from "@/lib/products/product-kinds";
import type { ComboPriceMode } from "@/lib/sales/combo-pricing";
import type {
  ExchangeSettlementKind,
  RefundMethod,
  ReturnCondition,
  SaleChannel,
  SaleDueKind,
  SalePaymentStatus,
  SaleStatus,
  TenderPhase,
} from "@/lib/sales/sale-types";
import type { TenderKind } from "@/lib/settings/sections/tenders";
// Posmic CG-37 (D-490): a line sold in a pack keeps it beside its base-unit figures.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { linePackFromRow, packColumnsOf } from "@/lib/pack-units/pack-unit-lines";

/**
 * Sales and returns as the services read and write them: each PostgreSQL row
 * with its child rows (lib/pg/schema/sales.ts), in the shape a lean MongoDB
 * read gave the document (models/sale.model.ts, sale-return.model.ts), so the
 * rules, the hooks, the till and the views read the same fields as before:
 *
 * - every id is its 24-hex string;
 * - a child table's rows are the array again, in `position` order;
 * - a line's `unit_*` columns are its `unit` again, its tax columns and
 *   `sale_line_taxes` its `tax`, a return's `refund_*` columns and
 *   `sale_return_balance_refunds` its `refund`;
 * - JSONB comes back with its dates as `Date`s again;
 * - a column left NULL is a field never set, so it is left out, except where
 *   the Mongo schema defaulted the field to null (said on each field).
 *
 * The parents are selected by the caller (`salesOf`, `saleReturnsOf` take the
 * rows), so a list keeps its own filter, order and page. Inside a
 * transaction every read runs after the other: pg takes one query at a time
 * on a transaction's client.
 *
 * Accounting reads the same tables through its own readers
 * (lib/accounting/posting-sources.ts); gift cards and loyalty get these
 * records through the sale hooks (lib/sales/sale-hooks.ts).
 */

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/**
 * Roles review 10: a colleague's approval of one till action
 * (lib/pos/manager-approval.ts), kept on the sale, the return or the cash
 * movement it was given for. JSONB holds `at` as text (`approvalJson`).
 */
export interface ManagerApprovalRecord {
  /** The approver's user id. */
  by: string;
  /** Their name when they approved it. */
  byName: string;
  /** `ApprovalAction`s (lib/access/role-limits.ts). */
  actions: string[];
  at: Date;
}

export interface SaleUnitRecord {
  /** Null: a line without a catalogue unit (the piece). */
  _id: string | null;
  name: string;
  symbol: string;
  decimals: number;
}

export interface SaleLineTaxComponentRecord {
  rateId: string;
  name: string;
  code?: string;
  /** Percent; 0 for a fixed rate. */
  rate: number;
  compound: boolean;
  /** A fixed rate's amount per unit (G4). */
  fixed?: number;
  taxable: number;
  tax: number;
}

export interface SaleLineTaxRecord {
  /** Percent, after compounding. */
  rate: number;
  taxable: number;
  tax: number;
  components: SaleLineTaxComponentRecord[];
}

export interface SaleLineDiscountRecord {
  type: "percent" | "amount";
  value: number;
  amount: number;
  /** A combo's part: `amount` is its share of the combo's saving plus `extra`, its share of a discount on top. */
  source?: "combo" | "promotion";
  extra?: number;
  /** "promotion" (CRM P41): the automatic offer that took `amount` off, and what the receipt called it. */
  promotionId?: string;
  label?: string;
}

/**
 * A combo sold on the sale (docs/COMBO_PLAN.md §4.2), as the customer took
 * it: its parts are the lines naming it (`comboId`).
 */
export interface SaleComboRecord {
  _id: string;
  productId: string;
  name: string;
  sku?: string;
  barcode?: string;
  /** Whole combos. */
  qty: number;
  /** One combo's price as it was taken, before any discount on top. */
  unitPrice: number;
  /** The parts bought separately, for the whole quantity. */
  listTotal: number;
  priceMode: ComboPriceMode;
  percentOff?: number;
  /** A discount on top of the combo's price, for the whole quantity. */
  extraDiscount: number;
  returnedQty: number;
}

export interface SaleLineGiftCardRecord {
  reloadCardId?: string | null;
  recipientEmail?: string;
  cards?: Array<{ giftCardId: string; number: string; last4: string; amount: number }>;
}

export interface SaleBatchRecord {
  number: string;
  expiry: string | null;
  /** The day the batch was made (MFG); absent when not known. */
  manufactured?: string | null;
  qty: number;
}

export interface SaleLineRecord {
  _id: string;
  productId: string;
  /** Null for a product without variants (the Mongo default). */
  variantId: string | null;
  kind: ProductKind;
  name: string;
  productName: string;
  variantName?: string;
  sku?: string;
  barcode?: string;
  image?: string;
  unit: SaleUnitRecord;
  qty: number;
  /** Per unit, net of tax for an inclusive sale. */
  unitPrice: number;
  /** Absent = unknown, never 0. */
  unitCost?: number;
  batches?: SaleBatchRecord[];
  lineDiscount?: SaleLineDiscountRecord;
  saleDiscount: number;
  amount: number;
  /** Null when the line carried no tax (the Mongo default). */
  tax: SaleLineTaxRecord | null;
  taxGroupId: string | null;
  /** How the group's sales were reported when sold (G8); absent with no group, or before G8. */
  taxTreatment?: string | null;
  note?: string;
  returnedQty: number;
  oversold?: boolean;
  giftCard?: SaleLineGiftCardRecord;
  /** The combo this line is a part of (`SaleRecord.combos`); absent for a line sold on its own. */
  comboId?: string;
  /** Units of this part in one combo: `qty` is this × the combo's qty. */
  comboQtyEach?: number;
  /** A restaurant line's modifier options, as sold (their price is in `unitPrice`); absent with none. */
  modifiers?: SaleLineModifierJson[];
  /** The order's line (`sale_draft_lines`) this line sold, when the sale completed an order (a combo's parts name the combo's line). */
  draftLineId?: string;
  /** BT port wave 1 (grocery weights): weighed with its container; `qty` is the net. */
  weight?: { gross: number; tare: number; tareSource: string };
  /**
   * Posmic CG-37 (D-490): sold in a pack: the pack, its factor then and how many (`qty` = pack.qty × factor; `qty`,
   * `unitPrice`, `unitCost` and `unit` stay the base unit's). Absent: sold in the base unit.
   */
  pack?: LinePack;
  /** Who did the service (a salon's stylist): an employee's id; absent on any other line. */
  providerEmployeeId?: string;
}

export interface SaleTenderRecord {
  method: TenderKind;
  amount: number;
  tendered?: number;
  change?: number;
  reference?: string;
  kind: TenderPhase;
  collectedAt: Date;
  collectedBy?: string;
  requestId?: string;
  sessionId?: string;
  meta?: Record<string, unknown>;
  settlement?: Record<string, unknown>;
}

export interface SaleDiscountMetaRecord {
  type: "percent" | "amount";
  value: number;
  reason?: string;
  note?: string;
  /** CRM §4.10: a coupon's discount, with the coupon and the code typed. */
  source?: "coupon";
  couponId?: string;
  code?: string;
}

export interface SaleTaxExemptionRecord {
  reason: string;
  reference?: string;
  source: "manual" | "customer";
  by?: string;
  at: Date;
}

export interface SaleRoundingRecord {
  increment: number;
  mode: "nearest" | "up" | "down";
  /** Positive when the customer paid more than the exact total. */
  adjustment: number;
}

export interface SaleOversoldLineRecord {
  productId: string;
  variantId: string | null;
  name: string;
  requested: number;
  available: number;
}

/** The oversold lines as stored (JSONB, which may lack a name or a variant), in the record shape. */
export function oversoldLinesOf(lines: ReadonlyArray<{ productId: string; variantId?: string | null; name?: string; requested: number; available: number }>): SaleOversoldLineRecord[] {
  return lines.map((line) => ({ ...line, variantId: line.variantId ?? null, name: line.name ?? "" }));
}

export interface SaleRecord {
  _id: string;
  number: string;
  channel: SaleChannel;
  locationId: string;
  registerId: string | null;
  registerSessionId: string | null;
  cashierId: string;
  salespersonId: string | null;
  customerId: string | null;
  customerName?: string;
  /** G2: the customer's tax ID as it stood at the sale. */
  customerTaxId?: string;
  currency: string;
  lines: SaleLineRecord[];
  /** The combos sold on it, in the order rung up; absent when none. */
  combos?: SaleComboRecord[];
  subtotal: number;
  discount: number;
  discountMeta?: SaleDiscountMetaRecord;
  tax: number;
  pricesIncludeTax: boolean;
  taxExemption?: SaleTaxExemptionRecord;
  rounding?: SaleRoundingRecord;
  total: number;
  tenders: SaleTenderRecord[];
  paidAmount: number;
  due: number;
  dueKind: SaleDueKind | null;
  paymentStatus: SalePaymentStatus;
  paidAt?: Date;
  status: SaleStatus;
  voidedAt?: Date;
  voidedBy?: string;
  voidReason?: string;
  approvals?: ManagerApprovalRecord[];
  returnedTotal: number;
  writtenOffAmount?: number;
  note?: string;
  clientRequestId?: string;
  /** The public kiosk order this ordinary POS sale settled, when applicable. */
  kioskOrderId?: string;
  /** The order (sale draft) this sale completed: a restaurant tab paid at the till (lib/sales/sale-drafts.ts). */
  draftId?: string;
  localReceiptNumber?: string;
  soldAt: Date;
  syncedAt?: Date;
  oversoldLines?: SaleOversoldLineRecord[];
  stockKey?: string;
  enteredBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SaleReturnLineRecord {
  _id: string;
  saleLineId: string;
  productId: string;
  variantId: string | null;
  kind: ProductKind;
  name: string;
  sku?: string;
  qty: number;
  unitPrice: number;
  unitCost?: number;
  amount: number;
  tax: number;
  condition: ReturnCondition;
  restocked: boolean;
  batches?: SaleBatchRecord[];
}

export type BalanceRefundMethod = "store_credit" | "gift_card" | "loyalty";

export interface SaleReturnBalanceRefundRecord {
  method: BalanceRefundMethod;
  amount: number;
  points?: number;
  cardNumber?: string;
  balanceAfter?: number;
  transactionId?: string;
}

export interface SaleReturnRefundRecord {
  method: RefundMethod;
  amount: number;
  reference?: string;
  requestId?: string;
  storeCreditTransactionId?: string;
  balances?: SaleReturnBalanceRefundRecord[];
}

export type { ExchangeSettlementKind };

export interface ExchangeSettlementRecord {
  _id: string;
  kind: ExchangeSettlementKind;
  amount: number;
  at: Date;
  by: string;
  byName?: string;
  storeCreditTransactionId?: string;
  registerSessionId?: string;
  requestId: string;
}

export interface SaleReturnRecord {
  _id: string;
  number: string;
  saleId: string;
  saleNumber: string;
  locationId: string;
  registerId: string | null;
  registerSessionId: string | null;
  cashierId: string;
  salespersonId: string | null;
  customerId: string | null;
  currency: string;
  lines: SaleReturnLineRecord[];
  reason: string;
  note?: string;
  subtotal: number;
  tax: number;
  total: number;
  refund: SaleReturnRefundRecord;
  approval?: ManagerApprovalRecord;
  /** Null until an exchange sale spends the refund. */
  exchangeSaleId: string | null;
  exchangeSettlements?: ExchangeSettlementRecord[];
  exchangeSettled?: number;
  requestId: string;
  stockKey?: string;
  returnedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type SaleRow = typeof sales.$inferSelect;
export type SaleReturnRow = typeof saleReturns.$inferSelect;

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

/** A NULL column left out of a record, any other value kept. */
function present<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/** Rows of a child table by their parent's id, in the order given (position). */
function byParent<R>(rows: readonly R[], parentOf: (row: R) => string): Map<string, R[]> {
  const map = new Map<string, R[]>();
  for (const row of rows) {
    const parent = parentOf(row);
    const list = map.get(parent);
    if (list) list.push(row);
    else map.set(parent, [row]);
  }
  return map;
}

/** A JSON date (an ISO string, or a Date a caller wrote) as a Date. */
function dateOf(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

/** An approval as JSONB keeps it: the date as text. */
export function approvalJson(approval: ManagerApprovalRecord): { by: string; byName: string; actions: string[]; at: string } {
  return { by: String(approval.by), byName: approval.byName ?? "", actions: [...approval.actions], at: dateOf(approval.at).toISOString() };
}

/** An approval read back from JSONB. */
export function approvalOf(json: { by: string; byName?: string; actions?: string[]; at: string | Date }): ManagerApprovalRecord {
  return { by: String(json.by), byName: json.byName ?? "", actions: [...(json.actions ?? [])], at: dateOf(json.at) };
}

/** A sale or return id as stored, or null when the value is none. */
export function saleIdOf(value: unknown): string | null {
  return idOrNull(value);
}

// ---------------------------------------------------------------------------
// Reading sales
// ---------------------------------------------------------------------------

type LineRow = typeof saleLines.$inferSelect;
type LineTaxRow = typeof saleLineTaxes.$inferSelect;
type LineBatchRow = typeof saleLineBatches.$inferSelect;
type TenderRow = typeof saleTenders.$inferSelect;
type ComboRow = typeof saleCombos.$inferSelect;

function tenderRecordOf(row: TenderRow): SaleTenderRecord {
  return {
    method: row.method,
    amount: row.amount,
    ...present("tendered", row.tendered),
    ...present("change", row.change),
    ...present("reference", row.reference),
    kind: row.kind,
    collectedAt: row.collectedAt,
    ...present("collectedBy", row.collectedBy),
    ...present("requestId", row.requestId),
    ...present("sessionId", row.sessionId),
    ...present("meta", row.meta),
    ...present("settlement", row.settlement),
  };
}

function lineRecordOf(row: LineRow, taxes: readonly LineTaxRow[], batches: readonly LineBatchRow[]): SaleLineRecord {
  const tax: SaleLineTaxRecord | null =
    row.taxRate !== null && row.taxable !== null && row.tax !== null
      ? {
          rate: row.taxRate,
          taxable: row.taxable,
          tax: row.tax,
          components: taxes.map((component) => ({
            rateId: component.rateId,
            name: component.name,
            ...present("code", component.code),
            rate: component.rate,
            compound: component.compound,
            ...(component.fixedAmount !== null && component.fixedAmount !== undefined ? { fixed: component.fixedAmount } : {}),
            taxable: component.taxable,
            tax: component.tax,
          })),
        }
      : null;
  return {
    _id: row._id,
    productId: row.productId,
    variantId: row.variantId ?? null,
    kind: row.kind,
    name: row.name,
    productName: row.productName,
    ...present("variantName", row.variantName),
    ...present("sku", row.sku),
    ...present("barcode", row.barcode),
    ...present("image", row.image),
    unit: { _id: row.unitId ?? null, name: row.unitName, symbol: row.unitSymbol, decimals: row.unitDecimals },
    qty: row.qty,
    ...(row.grossQty !== null && row.grossQty !== undefined && row.tareQty !== null && row.tareQty !== undefined ? { weight: { gross: Number(row.grossQty), tare: Number(row.tareQty), tareSource: row.tareSource ?? "manual" } } : {}),
    unitPrice: row.unitPrice,
    ...present("unitCost", row.unitCost),
    // Who did the service.
    ...present("providerEmployeeId", row.providerEmployeeId),
    ...(batches.length > 0
      ? {
          batches: batches.map((batch) => ({
            number: batch.number,
            expiry: batch.expiry ?? null,
            ...(batch.manufactured ? { manufactured: batch.manufactured } : {}),
            qty: batch.qty,
          })),
        }
      : {}),
    ...present("lineDiscount", row.lineDiscount),
    saleDiscount: row.saleDiscount,
    amount: row.amount,
    tax,
    taxGroupId: row.taxGroupId ?? null,
    ...present("taxTreatment", row.taxTreatment),
    ...present("note", row.note),
    returnedQty: row.returnedQty,
    ...(row.oversold ? { oversold: true } : {}),
    ...(row.giftCard ? { giftCard: { ...row.giftCard } } : {}),
    ...present("comboId", row.comboId),
    ...present("comboQtyEach", row.comboQtyEach),
    ...(row.modifiers && row.modifiers.length > 0 ? { modifiers: row.modifiers.map((modifier) => ({ ...modifier })) } : {}),
    ...present("draftLineId", row.draftLineId),
    ...((): { pack?: LinePack } => {
      const pack = linePackFromRow(row);
      return pack ? { pack } : {};
    })(),
  };
}

function comboRecordOf(row: ComboRow): SaleComboRecord {
  return {
    _id: row._id,
    productId: row.productId,
    name: row.name,
    ...present("sku", row.sku),
    ...present("barcode", row.barcode),
    qty: row.qty,
    unitPrice: row.unitPrice,
    listTotal: row.listTotal,
    priceMode: row.priceMode,
    ...present("percentOff", row.percentOff),
    extraDiscount: row.extraDiscount,
    returnedQty: row.returnedQty,
  };
}

function saleRecordOf(row: SaleRow, lines: SaleLineRecord[], tenders: SaleTenderRecord[], combos: SaleComboRecord[] = []): SaleRecord {
  return {
    _id: row._id,
    number: row.number,
    channel: row.channel,
    locationId: row.locationId,
    registerId: row.registerId ?? null,
    registerSessionId: row.registerSessionId ?? null,
    cashierId: row.cashierId,
    salespersonId: row.salespersonId ?? null,
    customerId: row.customerId ?? null,
    ...present("customerName", row.customerName),
    ...present("customerTaxId", row.customerTaxId),
    currency: row.currency,
    lines,
    ...(combos.length > 0 ? { combos } : {}),
    subtotal: row.subtotal,
    discount: row.discount,
    ...present("discountMeta", row.discountMeta),
    tax: row.tax,
    pricesIncludeTax: row.pricesIncludeTax,
    ...(row.taxExemption ? { taxExemption: { ...row.taxExemption, at: dateOf(row.taxExemption.at) } } : {}),
    ...present("rounding", row.rounding),
    total: row.total,
    tenders,
    paidAmount: row.paidAmount,
    due: row.due,
    dueKind: row.dueKind ?? null,
    paymentStatus: row.paymentStatus,
    ...present("paidAt", row.paidAt),
    status: row.status,
    ...present("voidedAt", row.voidedAt),
    ...present("voidedBy", row.voidedBy),
    ...present("voidReason", row.voidReason),
    ...(row.approvals ? { approvals: row.approvals.map(approvalOf) } : {}),
    returnedTotal: row.returnedTotal,
    ...present("writtenOffAmount", row.writtenOffAmount),
    ...present("note", row.note),
    ...present("clientRequestId", row.clientRequestId),
    ...present("kioskOrderId", row.kioskOrderId),
    ...present("draftId", row.draftId),
    ...present("localReceiptNumber", row.localReceiptNumber),
    soldAt: row.soldAt,
    ...present("syncedAt", row.syncedAt),
    ...(row.oversoldLines ? { oversoldLines: oversoldLinesOf(row.oversoldLines) } : {}),
    ...present("stockKey", row.stockKey),
    ...present("enteredBy", row.enteredBy),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The sales these rows are, each with its lines (their taxes and batches) and tenders, in the rows' order. */
export async function salesOf(rows: readonly SaleRow[], executor: Executor = db): Promise<SaleRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const lineRows = await executor.select().from(saleLines).where(inArray(saleLines.saleId, ids)).orderBy(asc(saleLines.saleId), asc(saleLines.position));
  const lineIds = lineRows.map((line) => line._id);
  const taxRows = lineIds.length
    ? await executor.select().from(saleLineTaxes).where(inArray(saleLineTaxes.saleLineId, lineIds)).orderBy(asc(saleLineTaxes.saleLineId), asc(saleLineTaxes.position))
    : [];
  const batchRows = lineIds.length
    ? await executor.select().from(saleLineBatches).where(inArray(saleLineBatches.saleLineId, lineIds)).orderBy(asc(saleLineBatches.saleLineId), asc(saleLineBatches.position))
    : [];
  const tenderRows = await executor.select().from(saleTenders).where(inArray(saleTenders.saleId, ids)).orderBy(asc(saleTenders.saleId), asc(saleTenders.position));
  // Only a sale with a combo has rows here: the other sales cost no more than the query.
  const comboRows = lineRows.some((line) => line.comboId)
    ? await executor.select().from(saleCombos).where(inArray(saleCombos.saleId, ids)).orderBy(asc(saleCombos.saleId), asc(saleCombos.position))
    : [];
  const taxesOf = byParent(taxRows, (row) => row.saleLineId);
  const batchesOf = byParent(batchRows, (row) => row.saleLineId);
  const linesOf = byParent(lineRows, (row) => row.saleId);
  const tendersOf = byParent(tenderRows, (row) => row.saleId);
  const combosOf = byParent(comboRows, (row) => row.saleId);
  return rows.map((row) =>
    saleRecordOf(
      row,
      (linesOf.get(row._id) ?? []).map((line) => lineRecordOf(line, taxesOf.get(line._id) ?? [], batchesOf.get(line._id) ?? [])),
      (tendersOf.get(row._id) ?? []).map(tenderRecordOf),
      (combosOf.get(row._id) ?? []).map(comboRecordOf),
    ),
  );
}

/** One sale by id, or null (an id that is none reads as no sale). */
export async function readSale(id: unknown, executor: Executor = db): Promise<SaleRecord | null> {
  const saleId = idOrNull(id);
  if (!saleId) return null;
  const rows = await executor.select().from(sales).where(eq(sales._id, saleId)).limit(1);
  return (await salesOf(rows, executor))[0] ?? null;
}

/** The sale a till's request key made, or null. */
export async function readSaleByClientRequestId(clientRequestId: string, executor: Executor = db): Promise<SaleRecord | null> {
  const rows = await executor.select().from(sales).where(eq(sales.clientRequestId, clientRequestId)).limit(1);
  return (await salesOf(rows, executor))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Writing sales
// ---------------------------------------------------------------------------

/** What a new sale is written from: the record without the timestamps the database sets. */
export type NewSaleRecord = Omit<SaleRecord, "createdAt" | "updatedAt">;

function tenderValues(saleId: string, tender: SaleTenderRecord, position: number): typeof saleTenders.$inferInsert {
  return {
    saleId,
    position,
    method: tender.method,
    amount: tender.amount,
    tendered: tender.tendered ?? null,
    change: tender.change ?? null,
    reference: tender.reference ?? null,
    kind: tender.kind,
    collectedAt: dateOf(tender.collectedAt),
    collectedBy: tender.collectedBy ?? null,
    requestId: tender.requestId ?? null,
    sessionId: tender.sessionId ?? null,
    meta: tender.meta ?? null,
    settlement: tender.settlement ?? null,
  };
}

/**
 * Writes a new sale: its row, then its lines (with their tax components and
 * batches) and its tenders, in order. Inside the caller's transaction; a
 * second sale with the same `clientRequestId` or number is refused by its
 * unique key (23505).
 */
export async function insertSale(tx: Tx, sale: NewSaleRecord): Promise<void> {
  await tx.insert(sales).values({
    _id: sale._id,
    number: sale.number,
    channel: sale.channel,
    locationId: sale.locationId,
    registerId: sale.registerId,
    registerSessionId: sale.registerSessionId,
    cashierId: sale.cashierId,
    salespersonId: sale.salespersonId,
    customerId: sale.customerId,
    customerName: sale.customerName ?? null,
    customerTaxId: sale.customerTaxId ?? null,
    currency: sale.currency,
    subtotal: sale.subtotal,
    discount: sale.discount,
    discountMeta: sale.discountMeta ?? null,
    tax: sale.tax,
    pricesIncludeTax: sale.pricesIncludeTax,
    taxExemption: sale.taxExemption ? { ...sale.taxExemption, at: dateOf(sale.taxExemption.at).toISOString() } : null,
    rounding: sale.rounding ?? null,
    total: sale.total,
    paidAmount: sale.paidAmount,
    due: sale.due,
    dueKind: sale.dueKind,
    paymentStatus: sale.paymentStatus,
    paidAt: sale.paidAt ?? null,
    status: sale.status,
    voidedAt: sale.voidedAt ?? null,
    voidedBy: sale.voidedBy ?? null,
    voidReason: sale.voidReason ?? null,
    approvals: sale.approvals ? sale.approvals.map(approvalJson) : null,
    returnedTotal: sale.returnedTotal,
    writtenOffAmount: sale.writtenOffAmount ?? null,
    note: sale.note ?? null,
    clientRequestId: sale.clientRequestId ?? null,
    kioskOrderId: sale.kioskOrderId ?? null,
    draftId: sale.draftId ?? null,
    localReceiptNumber: sale.localReceiptNumber ?? null,
    soldAt: sale.soldAt,
    syncedAt: sale.syncedAt ?? null,
    oversoldLines: sale.oversoldLines ?? null,
    stockKey: sale.stockKey ?? null,
    enteredBy: sale.enteredBy ?? null,
  });
  // The combos before the lines that name them.
  if (sale.combos && sale.combos.length > 0) {
    await tx.insert(saleCombos).values(
      sale.combos.map((combo, position) => ({
        _id: combo._id,
        saleId: sale._id,
        position,
        productId: combo.productId,
        name: combo.name,
        sku: combo.sku ?? null,
        barcode: combo.barcode ?? null,
        qty: combo.qty,
        unitPrice: combo.unitPrice,
        listTotal: combo.listTotal,
        priceMode: combo.priceMode,
        percentOff: combo.percentOff ?? null,
        extraDiscount: combo.extraDiscount,
        returnedQty: combo.returnedQty,
      })),
    );
  }
  if (sale.lines.length > 0) {
    await tx.insert(saleLines).values(
      sale.lines.map((line, position) => ({
        _id: line._id,
        saleId: sale._id,
        position,
        productId: line.productId,
        variantId: line.variantId,
        kind: line.kind,
        name: line.name,
        productName: line.productName,
        variantName: line.variantName ?? null,
        sku: line.sku ?? null,
        barcode: line.barcode ?? null,
        image: line.image ?? null,
        unitId: line.unit._id,
        unitName: line.unit.name,
        unitSymbol: line.unit.symbol,
        unitDecimals: line.unit.decimals,
        qty: line.qty,
        unitPrice: line.unitPrice,
        unitCost: line.unitCost ?? null,
        lineDiscount: line.lineDiscount ?? null,
        saleDiscount: line.saleDiscount,
        amount: line.amount,
        taxRate: line.tax ? line.tax.rate : null,
        taxable: line.tax ? line.tax.taxable : null,
        tax: line.tax ? line.tax.tax : null,
        taxGroupId: line.taxGroupId,
        taxTreatment: line.taxTreatment ?? null,
        note: line.note ?? null,
        returnedQty: line.returnedQty,
        oversold: line.oversold === true,
        giftCard: line.giftCard ?? null,
        comboId: line.comboId ?? null,
        comboQtyEach: line.comboQtyEach ?? null,
        modifiers: line.modifiers && line.modifiers.length > 0 ? line.modifiers : null,
        draftLineId: line.draftLineId ?? null,
        ...packColumnsOf(line.pack),
        providerEmployeeId: line.providerEmployeeId ?? null,
      })),
    );
    const taxes = sale.lines.flatMap((line) =>
      (line.tax?.components ?? []).map((component, position) => ({
        saleLineId: line._id,
        position,
        rateId: component.rateId,
        name: component.name,
        code: component.code ?? null,
        rate: component.rate,
        compound: component.compound,
        fixedAmount: typeof component.fixed === "number" ? component.fixed : null,
        taxable: component.taxable,
        tax: component.tax,
      })),
    );
    if (taxes.length > 0) await tx.insert(saleLineTaxes).values(taxes);
    const batches = sale.lines.flatMap((line) =>
      (line.batches ?? []).map((batch, position) => ({
        saleLineId: line._id,
        position,
        number: batch.number,
        expiry: batch.expiry,
        manufactured: batch.manufactured ?? null,
        qty: batch.qty,
      })),
    );
    if (batches.length > 0) await tx.insert(saleLineBatches).values(batches);
  }
  if (sale.tenders.length > 0) {
    await tx.insert(saleTenders).values(sale.tenders.map((tender, position) => tenderValues(sale._id, tender, position)));
  }
}

/** Appends tenders after the sale's last one (a balance taken at the till). */
export async function appendSaleTenders(tx: Tx, saleId: string, tenders: readonly SaleTenderRecord[]): Promise<void> {
  if (tenders.length === 0) return;
  const [last] = await tx
    .select({ position: saleTenders.position })
    .from(saleTenders)
    .where(eq(saleTenders.saleId, saleId))
    .orderBy(desc(saleTenders.position))
    .limit(1);
  const start = last ? last.position + 1 : 0;
  await tx.insert(saleTenders).values(tenders.map((tender, index) => tenderValues(saleId, tender, start + index)));
}

/** What each tender's `settle` recorded, on the tender at that position (`tenders.<i>.settlement`). */
export async function setTenderSettlements(tx: Tx, saleId: string, settlements: ReadonlyMap<number, Record<string, unknown>>): Promise<void> {
  for (const [position, settlement] of settlements) {
    await tx.update(saleTenders).set({ settlement }).where(and(eq(saleTenders.saleId, saleId), eq(saleTenders.position, position)));
  }
}

// ---------------------------------------------------------------------------
// Reading returns
// ---------------------------------------------------------------------------

type ReturnLineRow = typeof saleReturnLines.$inferSelect;
type ReturnBatchRow = typeof saleReturnLineBatches.$inferSelect;
type BalanceRefundRow = typeof saleReturnBalanceRefunds.$inferSelect;
type SettlementRow = typeof saleReturnExchangeSettlements.$inferSelect;

function returnLineRecordOf(row: ReturnLineRow, batches: readonly ReturnBatchRow[]): SaleReturnLineRecord {
  return {
    _id: row._id,
    saleLineId: row.saleLineId,
    productId: row.productId,
    variantId: row.variantId ?? null,
    kind: row.kind,
    name: row.name,
    ...present("sku", row.sku),
    qty: row.qty,
    unitPrice: row.unitPrice,
    ...present("unitCost", row.unitCost),
    amount: row.amount,
    tax: row.tax,
    condition: row.condition,
    restocked: row.restocked,
    ...(batches.length > 0 ? { batches: batches.map((batch) => ({ number: batch.number, expiry: batch.expiry ?? null, qty: batch.qty })) } : {}),
  };
}

function balanceRefundRecordOf(row: BalanceRefundRow): SaleReturnBalanceRefundRecord {
  return {
    method: row.method,
    amount: row.amount,
    ...present("points", row.points),
    ...present("cardNumber", row.cardNumber),
    ...present("balanceAfter", row.balanceAfter),
    ...present("transactionId", row.transactionId),
  };
}

function settlementRecordOf(row: SettlementRow): ExchangeSettlementRecord {
  return {
    _id: row._id,
    kind: row.kind,
    amount: row.amount,
    at: row.at,
    by: row.by,
    ...present("byName", row.byName),
    ...present("storeCreditTransactionId", row.storeCreditTransactionId),
    ...present("registerSessionId", row.registerSessionId),
    requestId: row.requestId,
  };
}

/** The returns these rows are, each with its lines (and their batches), balance refunds and settlements. */
export async function saleReturnsOf(rows: readonly SaleReturnRow[], executor: Executor = db): Promise<SaleReturnRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const lineRows = await executor
    .select()
    .from(saleReturnLines)
    .where(inArray(saleReturnLines.returnId, ids))
    .orderBy(asc(saleReturnLines.returnId), asc(saleReturnLines.position));
  const lineIds = lineRows.map((line) => line._id);
  const batchRows = lineIds.length
    ? await executor
        .select()
        .from(saleReturnLineBatches)
        .where(inArray(saleReturnLineBatches.returnLineId, lineIds))
        .orderBy(asc(saleReturnLineBatches.returnLineId), asc(saleReturnLineBatches.position))
    : [];
  const balanceRows = await executor
    .select()
    .from(saleReturnBalanceRefunds)
    .where(inArray(saleReturnBalanceRefunds.returnId, ids))
    .orderBy(asc(saleReturnBalanceRefunds.returnId), asc(saleReturnBalanceRefunds.position));
  const settlementRows = await executor
    .select()
    .from(saleReturnExchangeSettlements)
    .where(inArray(saleReturnExchangeSettlements.returnId, ids))
    .orderBy(asc(saleReturnExchangeSettlements.returnId), asc(saleReturnExchangeSettlements.position));
  const batchesOf = byParent(batchRows, (row) => row.returnLineId);
  const linesOf = byParent(lineRows, (row) => row.returnId);
  const balancesOf = byParent(balanceRows, (row) => row.returnId);
  const settlementsOf = byParent(settlementRows, (row) => row.returnId);
  return rows.map((row): SaleReturnRecord => {
    const balances = (balancesOf.get(row._id) ?? []).map(balanceRefundRecordOf);
    const settlements = (settlementsOf.get(row._id) ?? []).map(settlementRecordOf);
    return {
      _id: row._id,
      number: row.number,
      saleId: row.saleId,
      saleNumber: row.saleNumber,
      locationId: row.locationId,
      registerId: row.registerId ?? null,
      registerSessionId: row.registerSessionId ?? null,
      cashierId: row.cashierId,
      salespersonId: row.salespersonId ?? null,
      customerId: row.customerId ?? null,
      currency: row.currency,
      lines: (linesOf.get(row._id) ?? []).map((line) => returnLineRecordOf(line, batchesOf.get(line._id) ?? [])),
      reason: row.reason,
      ...present("note", row.note),
      subtotal: row.subtotal,
      tax: row.tax,
      total: row.total,
      refund: {
        method: row.refundMethod,
        amount: row.refundAmount,
        ...present("reference", row.refundReference),
        ...present("requestId", row.refundRequestId),
        ...present("storeCreditTransactionId", row.refundStoreCreditTransactionId),
        ...(balances.length > 0 ? { balances } : {}),
      },
      ...(row.approval ? { approval: approvalOf(row.approval) } : {}),
      exchangeSaleId: row.exchangeSaleId ?? null,
      ...(settlements.length > 0 ? { exchangeSettlements: settlements } : {}),
      ...present("exchangeSettled", row.exchangeSettled),
      requestId: row.requestId,
      ...present("stockKey", row.stockKey),
      returnedAt: row.returnedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

/** One return by id, or null. */
export async function readSaleReturn(id: unknown, executor: Executor = db): Promise<SaleReturnRecord | null> {
  const returnId = idOrNull(id);
  if (!returnId) return null;
  const rows = await executor.select().from(saleReturns).where(eq(saleReturns._id, returnId)).limit(1);
  return (await saleReturnsOf(rows, executor))[0] ?? null;
}

/** The return a till's request key made, or null. */
export async function readSaleReturnByRequestId(requestId: string, executor: Executor = db): Promise<SaleReturnRecord | null> {
  const rows = await executor.select().from(saleReturns).where(eq(saleReturns.requestId, requestId)).limit(1);
  return (await saleReturnsOf(rows, executor))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Writing returns
// ---------------------------------------------------------------------------

export type NewSaleReturnRecord = Omit<SaleReturnRecord, "createdAt" | "updatedAt">;

/**
 * Writes a new return: its row, then its lines (with their batches), its
 * balance refunds and any settlements. The refund's request key, store credit
 * row and balances may be filled in after (`setReturnRefund`), once the rows
 * they point at exist: the gift card, loyalty and store credit rows of a
 * refund name the return, and PostgreSQL checks that key as each row lands.
 */
export async function insertSaleReturn(tx: Tx, saleReturn: NewSaleReturnRecord): Promise<void> {
  await tx.insert(saleReturns).values({
    _id: saleReturn._id,
    number: saleReturn.number,
    saleId: saleReturn.saleId,
    saleNumber: saleReturn.saleNumber,
    locationId: saleReturn.locationId,
    registerId: saleReturn.registerId,
    registerSessionId: saleReturn.registerSessionId,
    cashierId: saleReturn.cashierId,
    salespersonId: saleReturn.salespersonId,
    customerId: saleReturn.customerId,
    currency: saleReturn.currency,
    reason: saleReturn.reason,
    note: saleReturn.note ?? null,
    subtotal: saleReturn.subtotal,
    tax: saleReturn.tax,
    total: saleReturn.total,
    refundMethod: saleReturn.refund.method,
    refundAmount: saleReturn.refund.amount,
    refundReference: saleReturn.refund.reference ?? null,
    refundRequestId: saleReturn.refund.requestId ?? null,
    refundStoreCreditTransactionId: saleReturn.refund.storeCreditTransactionId ?? null,
    approval: saleReturn.approval ? approvalJson(saleReturn.approval) : null,
    exchangeSaleId: saleReturn.exchangeSaleId,
    exchangeSettled: saleReturn.exchangeSettled ?? null,
    requestId: saleReturn.requestId,
    stockKey: saleReturn.stockKey ?? null,
    returnedAt: saleReturn.returnedAt,
  });
  if (saleReturn.lines.length > 0) {
    await tx.insert(saleReturnLines).values(
      saleReturn.lines.map((line, position) => ({
        _id: line._id,
        returnId: saleReturn._id,
        position,
        saleLineId: line.saleLineId,
        productId: line.productId,
        variantId: line.variantId,
        kind: line.kind,
        name: line.name,
        sku: line.sku ?? null,
        qty: line.qty,
        unitPrice: line.unitPrice,
        unitCost: line.unitCost ?? null,
        amount: line.amount,
        tax: line.tax,
        condition: line.condition,
        restocked: line.restocked,
      })),
    );
    const batches = saleReturn.lines.flatMap((line) =>
      (line.batches ?? []).map((batch, position) => ({ returnLineId: line._id, position, number: batch.number, expiry: batch.expiry, qty: batch.qty })),
    );
    if (batches.length > 0) await tx.insert(saleReturnLineBatches).values(batches);
  }
  await insertBalanceRefunds(tx, saleReturn._id, saleReturn.refund.balances ?? []);
  for (const settlement of saleReturn.exchangeSettlements ?? []) await appendExchangeSettlement(tx, saleReturn._id, settlement);
}

/** The refund's request key and store credit row, once they exist. */
export async function setReturnRefund(tx: Tx, returnId: string, refund: Pick<SaleReturnRefundRecord, "requestId" | "storeCreditTransactionId">): Promise<void> {
  if (refund.requestId === undefined && refund.storeCreditTransactionId === undefined) return;
  await tx
    .update(saleReturns)
    .set({
      ...(refund.requestId !== undefined ? { refundRequestId: refund.requestId } : {}),
      ...(refund.storeCreditTransactionId !== undefined ? { refundStoreCreditTransactionId: refund.storeCreditTransactionId } : {}),
    })
    .where(eq(saleReturns._id, returnId));
}

/** Part of a refund given back where the sale took it from, after any already written. */
export async function insertBalanceRefunds(tx: Tx, returnId: string, balances: readonly SaleReturnBalanceRefundRecord[]): Promise<void> {
  if (balances.length === 0) return;
  const existing = await tx.select({ position: saleReturnBalanceRefunds.position }).from(saleReturnBalanceRefunds).where(eq(saleReturnBalanceRefunds.returnId, returnId));
  const start = existing.reduce((max, row) => Math.max(max, row.position + 1), 0);
  await tx.insert(saleReturnBalanceRefunds).values(
    balances.map((entry, index) => ({
      returnId,
      position: start + index,
      method: entry.method,
      amount: entry.amount,
      points: entry.points ?? null,
      cardNumber: entry.cardNumber ?? null,
      balanceAfter: entry.balanceAfter ?? null,
      transactionId: entry.transactionId ?? null,
    })),
  );
}

/** One exchange settlement, after the return's others. */
export async function appendExchangeSettlement(tx: Tx, returnId: string, settlement: ExchangeSettlementRecord): Promise<void> {
  const existing = await tx
    .select({ position: saleReturnExchangeSettlements.position })
    .from(saleReturnExchangeSettlements)
    .where(eq(saleReturnExchangeSettlements.returnId, returnId));
  await tx.insert(saleReturnExchangeSettlements).values({
    _id: settlement._id,
    returnId,
    position: existing.reduce((max, row) => Math.max(max, row.position + 1), 0),
    kind: settlement.kind,
    amount: settlement.amount,
    at: settlement.at,
    by: settlement.by,
    byName: settlement.byName ?? null,
    storeCreditTransactionId: settlement.storeCreditTransactionId ?? null,
    registerSessionId: settlement.registerSessionId ?? null,
    requestId: settlement.requestId,
  });
}
