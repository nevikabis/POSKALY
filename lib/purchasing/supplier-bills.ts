import "server-only";

import { businessDay } from "../dates/business-time";

import { and, asc, count, desc, eq, gt, ilike, inArray, lt, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { postSupplierBillSafely } from "@/lib/accounting/post-events";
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
import { roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { goodsReceiptLines, goodsReceipts, supplierBillGoodsReceipts, supplierBillLines, supplierBills } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import {
  billDueDate,
  billLineVariance,
  billPaymentState,
  billVoidRefusal,
  isBillOverdue,
  planBillGoods,
  receiptBillingStatus,
  supplierReferenceKey,
} from "@/lib/purchasing/bill-rules";
import {
  actorColumns,
  readGoodsReceipts,
  readSupplierBill,
  type GoodsReceiptLineRecord,
  type GoodsReceiptRecord,
  type SupplierBillLineRecord,
  type SupplierBillRecord,
} from "@/lib/purchasing/purchase-records";
import type { PurchasingActor, PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import {
  actorRef,
  asValidationError,
  assertNotFuture,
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
import type { CreateSupplierBillInput, SupplierBillListQuery } from "@/lib/purchasing/purchasing-schemas";
import { purchaseDocumentAmounts } from "@/lib/purchasing/purchase-totals";
import type { SupplierBillKind, SupplierBillLineKind, SupplierBillStatus } from "@/lib/purchasing/purchase-statuses";
import { checkSupplierBill } from "@/lib/purchasing/purchase-validation";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { adjustSupplierPayable } from "@/lib/suppliers/supplier-balances";
import { loadTaxTables, taxGroupFrom } from "@/lib/tax/tax-data";
// Posmic CG-37 (D-490): a goods line billed in a pack (a carton of 24): kept in base units, matched in base units.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { basePurchaseLine, packColumnsOf, readLinePacks } from "@/lib/pack-units/pack-unit-lines";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * Supplier bills (accounts payable): goods lines billed against goods
 * receipts — never more than arrived less what went back — and charge lines
 * with no stock behind them. Input tax through M1's engine. The bill, the
 * receipts' billed quantities and the supplier's payable cache move in one
 * transaction. One bill per supplier invoice number per supplier.
 *
 * A bill recorded by mistake is voided (`voidSupplierBill`) while nothing
 * paid or credited it: the same three move back in one transaction, the
 * invoice number is freed, and the bill's journal is reversed after it.
 *
 * On PostgreSQL a bill is a `supplier_bills` row with its lines, payments,
 * credits and receipts in child tables (lib/purchasing/purchase-records.ts).
 */

/** Undoing a posted document is the accountant's (as a payment's reversal is). */
const BILL_VOID_PERMISSION = "accounting.reverse";

export interface SupplierBillLineView {
  id: string;
  kind: SupplierBillLineKind;
  goodsReceipt?: { id: string; number: string; lineId: string };
  productId?: string;
  variantId?: string | null;
  description: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  receivedUnitCost?: number;
  tax: { groupId: string | null; groupName?: string; rate: number };
  taxable: number;
  taxAmount: number;
  total: number;
  variance?: number;
  creditedQuantity: number;
  /** Posmic CG-37 (D-490): billed in a pack: `quantity` and `unitPrice` stay the base unit's. */
  pack?: LinePack;
}

export interface SupplierBillView {
  id: string;
  number: string;
  kind: SupplierBillKind;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  supplierReference?: string;
  billDate: string;
  dueDate: string;
  overdue: boolean;
  pricesIncludeTax: boolean;
  /** G17: the business accounts for the tax; `total` leaves it out. */
  reverseCharge: boolean;
  currency: string;
  lines: SupplierBillLineView[];
  subtotal: number;
  taxTotal: number;
  total: number;
  byRate: Array<{ rateId: string; name: string; rate: number; taxable: number; tax: number }>;
  varianceTotal: number;
  paidAmount: number;
  creditedAmount: number;
  dueAmount: number;
  status: SupplierBillStatus;
  payments: Array<{ id: string; number: string; amount: number; at: string }>;
  credits: Array<{ id: string; number: string; amount: number; at: string }>;
  goodsReceipts: Array<{ id: string; number: string }>;
  note?: string;
  createdBy?: string;
  /** A void bill: when, by whom and why. */
  voided?: { at: string; by?: string; reason?: string };
  can: { pay: boolean; void: boolean };
  createdAt: string;
}

export interface SupplierBillListRow {
  id: string;
  number: string;
  kind: SupplierBillKind;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  supplierReference?: string;
  billDate: string;
  dueDate: string;
  overdue: boolean;
  total: number;
  dueAmount: number;
  currency: string;
  status: SupplierBillStatus;
}

function lineView(line: SupplierBillLineRecord): SupplierBillLineView {
  return {
    id: String(line._id),
    kind: line.kind,
    ...(line.goodsReceiptId
      ? { goodsReceipt: { id: String(line.goodsReceiptId), number: line.goodsReceiptNumber ?? "", lineId: String(line.goodsReceiptLineId) } }
      : {}),
    ...(line.productId ? { productId: String(line.productId), variantId: line.variantId ? String(line.variantId) : null } : {}),
    description: line.description,
    ...(line.sku ? { sku: line.sku } : {}),
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    ...(line.receivedUnitCost !== undefined && line.receivedUnitCost !== null ? { receivedUnitCost: line.receivedUnitCost } : {}),
    tax: { groupId: line.tax?.groupId ?? null, ...(line.tax?.groupName ? { groupName: line.tax.groupName } : {}), rate: line.tax?.rate ?? 0 },
    taxable: line.taxable,
    taxAmount: line.taxAmount,
    total: line.total,
    ...(line.variance !== undefined && line.variance !== null ? { variance: line.variance } : {}),
    creditedQuantity: line.creditedQuantity ?? 0,
    // Posmic CG-37 (D-490): billed in a pack; `quantity` and `unitPrice` stay the base unit's.
    ...(line.pack ? { pack: line.pack } : {}),
  };
}

async function viewBill(doc: SupplierBillRecord, viewer: PurchasingViewer): Promise<SupplierBillView> {
  const [names, receipts, { timezone: timeZone }] = await Promise.all([
    locationNames([doc.locationId]),
    doc.goodsReceiptIds?.length
      ? db.select({ _id: goodsReceipts._id, number: goodsReceipts.number }).from(goodsReceipts).where(inArray(goodsReceipts._id, doc.goodsReceiptIds))
      : Promise.resolve([] as Array<{ _id: string; number: string }>),
    businessContext(),
  ]);
  const receiptNumber = new Map(receipts.map((receipt) => [receipt._id, receipt.number]));
  return {
    id: String(doc._id),
    number: doc.number,
    kind: doc.kind,
    supplier: { id: String(doc.supplierId), name: doc.supplierName },
    location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
    ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
    billDate: doc.billDate.toISOString(),
    dueDate: doc.dueDate.toISOString(),
    overdue: isBillOverdue(doc, new Date(), timeZone),
    pricesIncludeTax: doc.pricesIncludeTax === true,
    reverseCharge: doc.reverseCharge === true,
    currency: doc.currency,
    lines: doc.lines.map(lineView),
    subtotal: doc.subtotal,
    taxTotal: doc.taxTotal,
    total: doc.total,
    byRate: (doc.byRate ?? []).map((row) => ({ rateId: row.rateId, name: row.name, rate: row.rate, taxable: row.taxable, tax: row.tax })),
    varianceTotal: doc.varianceTotal ?? 0,
    paidAmount: doc.paidAmount ?? 0,
    creditedAmount: doc.creditedAmount ?? 0,
    dueAmount: doc.dueAmount ?? 0,
    status: doc.status,
    payments: (doc.payments ?? []).map((row) => ({ id: String(row.paymentId), number: row.paymentNumber, amount: row.amount, at: row.at.toISOString() })),
    credits: (doc.credits ?? []).map((row) => ({ id: String(row.purchaseReturnId), number: row.purchaseReturnNumber, amount: row.amount, at: row.at.toISOString() })),
    goodsReceipts: doc.goodsReceiptIds.filter((id) => receiptNumber.has(id)).map((id) => ({ id, number: receiptNumber.get(id)! })),
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    ...(doc.status === "void"
      ? {
          voided: {
            at: (doc.voidedAt ?? doc.updatedAt).toISOString(),
            ...(doc.voidedBy?.name ? { by: doc.voidedBy.name } : {}),
            ...(doc.voidReason ? { reason: doc.voidReason } : {}),
          },
        }
      : {}),
    can: {
      pay: doc.status !== "void" && hasPermission(viewer.permissions, "purchasing.pay") && (doc.dueAmount ?? 0) > 0,
      void: hasPermission(viewer.permissions, BILL_VOID_PERMISSION) && billVoidRefusal(doc) === null,
    },
    createdAt: doc.createdAt.toISOString(),
  };
}

/** The bill, if this viewer may see its branch (404 otherwise). */
export async function loadSupplierBill(id: string, viewer: PurchasingViewer): Promise<SupplierBillRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Supplier bill");
  const doc = await readSupplierBill(id);
  if (!doc) throw new NotFoundError("Supplier bill");
  assertVisible(viewer, doc.locationId, "Supplier bill");
  return doc;
}

/** The bill a request key made, if any. */
async function billByRequestKey(requestKey: string): Promise<SupplierBillRecord | null> {
  const [row] = await db.select({ _id: supplierBills._id }).from(supplierBills).where(eq(supplierBills.requestKey, requestKey)).limit(1);
  return row ? readSupplierBill(row._id) : null;
}

/** The supplier's bill already recorded under this invoice number, if any. */
async function twinBill(supplierId: string, referenceKey: string): Promise<{ _id: string; number: string } | null> {
  const [row] = await db
    .select({ _id: supplierBills._id, number: supplierBills.number })
    .from(supplierBills)
    .where(and(eq(supplierBills.supplierId, idOf(supplierId)), eq(supplierBills.supplierReferenceKey, referenceKey)))
    .limit(1);
  return row ?? null;
}

const goodsName = (line: Pick<GoodsReceiptLineRecord, "productName" | "variantName">) =>
  line.variantName ? `${line.productName} / ${line.variantName}` : line.productName;

/**
 * Moves billed quantities on a receipt's lines, in the caller's transaction:
 * each line named gets its new figure, and the receipt its billing status
 * (written even when unchanged, so two bills or returns of the same receipt
 * serialise on its row).
 */
async function setBilledQuantities(tx: Tx, receipt: GoodsReceiptRecord, billed: ReadonlyMap<string, number>): Promise<void> {
  const nextLines = receipt.lines.map((line) => (billed.has(String(line._id)) ? { ...line, billedQuantity: billed.get(String(line._id))! } : line));
  await tx.update(goodsReceipts).set({ billingStatus: receiptBillingStatus(nextLines) }).where(eq(goodsReceipts._id, receipt._id));
  for (const [lineId, quantity] of billed) {
    await tx.update(goodsReceiptLines).set({ billedQuantity: quantity }).where(eq(goodsReceiptLines._id, idOf(lineId)));
  }
}

/** A new bill, its lines and the receipts it bills, as rows. */
async function insertBill(tx: Tx, doc: Omit<SupplierBillRecord, "createdAt" | "updatedAt">): Promise<void> {
  const now = new Date();
  const createdBy = actorColumns(doc.createdBy);
  await tx.insert(supplierBills).values({
    _id: doc._id,
    number: doc.number,
    kind: doc.kind,
    supplierId: doc.supplierId,
    supplierName: doc.supplierName,
    locationId: doc.locationId,
    supplierReference: doc.supplierReference ?? null,
    supplierReferenceKey: doc.supplierReferenceKey ?? null,
    billDate: doc.billDate,
    dueDate: doc.dueDate,
    pricesIncludeTax: doc.pricesIncludeTax,
    reverseCharge: doc.reverseCharge === true,
    currency: doc.currency,
    subtotal: doc.subtotal,
    taxTotal: doc.taxTotal,
    total: doc.total,
    byRate: doc.byRate,
    varianceTotal: doc.varianceTotal,
    paidAmount: doc.paidAmount,
    creditedAmount: doc.creditedAmount,
    dueAmount: doc.dueAmount,
    status: doc.status,
    note: doc.note ?? null,
    createdByUserId: createdBy.userId,
    createdByName: createdBy.name,
    requestKey: doc.requestKey ?? null,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(supplierBillLines).values(
    doc.lines.map((line, position) => ({
      _id: line._id,
      supplierBillId: doc._id,
      position,
      kind: line.kind,
      goodsReceiptId: line.goodsReceiptId ? idOf(line.goodsReceiptId) : null,
      goodsReceiptLineId: line.goodsReceiptLineId ? idOf(line.goodsReceiptLineId) : null,
      goodsReceiptNumber: line.goodsReceiptNumber ?? null,
      productId: line.productId ? idOf(line.productId) : null,
      variantId: line.variantId ? idOf(line.variantId) : null,
      description: line.description,
      sku: line.sku ?? null,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      receivedUnitCost: line.receivedUnitCost ?? null,
      tax: line.tax,
      taxable: line.taxable,
      taxAmount: line.taxAmount,
      total: line.total,
      variance: line.variance ?? null,
      creditedQuantity: line.creditedQuantity,
      creditedTaxable: line.creditedTaxable,
      creditedTax: line.creditedTax,
      ...packColumnsOf(line.pack),
    })),
  );
  if (doc.goodsReceiptIds.length > 0) {
    await tx.insert(supplierBillGoodsReceipts).values(doc.goodsReceiptIds.map((goodsReceiptId) => ({ supplierBillId: doc._id, goodsReceiptId: idOf(goodsReceiptId) })));
  }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createSupplierBill(input: CreateSupplierBillInput & { requestKey?: string }, actor: PurchasingActor): Promise<SupplierBillView> {
  if (!hasPermission(actor.permissions, "purchasing.bill")) throw new AuthorizationError("You cannot record supplier bills");
  try {
    assertLocationAccess(actor.scope, input.locationId);
  } catch {
    throw new AuthorizationError("You can only record bills for a branch you work at");
  }
  if (input.requestKey) {
    const existing = await billByRequestKey(input.requestKey);
    if (existing) return viewBill(existing, actor);
  }
  const [supplier, , settings, tables] = await Promise.all([
    requireSupplier(input.supplierId, { active: false }),
    requireBranch(input.locationId),
    purchasingSettings(),
    loadTaxTables(),
  ]);

  // The supplier's invoice exists already: it is never dated after today (its due date may be).
  await assertNotFuture(input.billDate, "billDate");
  const billDate = input.billDate ?? new Date();
  const dueDate = input.dueDate ?? billDueDate(billDate, supplier.paymentTermsDays);
  if (dueDate.toISOString().slice(0, 10) < billDate.toISOString().slice(0, 10)) {
    throw new ValidationError({ dueDate: ["A bill cannot fall due before its date"] });
  }
  const referenceKey = supplierReferenceKey(input.supplierReference);
  // Their invoice recorded already is the first thing to say (the unique index catches a race).
  if (referenceKey) {
    const twin = await twinBill(supplier.id, referenceKey);
    if (twin) throw new ConflictError(`This supplier's invoice ${input.supplierReference?.trim()} is already recorded as ${twin.number}`, { billId: String(twin._id) });
  }

  // The receipt lines the goods lines bill: read here for their names and costs, checked again in the transaction.
  const goodsIds = input.lines.flatMap((line) => (line.kind === "goods" ? [idOf(line.goodsReceiptLineId)] : []));
  const receipts = goodsIds.length
    ? await readGoodsReceipts(
        db,
        inArray(goodsReceipts._id, db.select({ id: goodsReceiptLines.goodsReceiptId }).from(goodsReceiptLines).where(inArray(goodsReceiptLines._id, goodsIds))),
      )
    : [];
  const receiptLine = new Map<string, { receipt: GoodsReceiptRecord; line: GoodsReceiptLineRecord }>();
  for (const receipt of receipts) for (const line of receipt.lines) receiptLine.set(String(line._id), { receipt, line });
  // Posmic CG-37 (D-490): a goods line may be billed in any pack the item is bought in, whatever it arrived in;
  // from here on every quantity and price is the base unit's, so the bill meets the receipt (and the match) in it.
  const billPacks = await readLinePacks(
    input.lines.map((line) => {
      const received = line.kind === "goods" ? receiptLine.get(idOf(line.goodsReceiptLineId))?.line : undefined;
      return { productId: received?.productId ?? "", variantId: received?.variantId ?? null, packUnitId: line.kind === "goods" ? (line.packUnitId ?? null) : null };
    }),
    "buy",
  );
  const basedBill = input.lines.map((line, index) => {
    const received = line.kind === "goods" ? receiptLine.get(idOf(line.goodsReceiptLineId))?.line : undefined;
    return basePurchaseLine(line, billPacks[index], received?.unit ?? { decimals: 6, symbol: "" }, `lines.${index}`, "unitPrice");
  });
  input = { ...input, lines: basedBill.map((entry) => entry.line) };
  const packsOfBill: Array<LinePack | null> = basedBill.map((entry) => entry.pack);

  const groups: Array<ResolvedTaxGroup | null> = input.lines.map((line, index) => {
    if (line.kind === "goods") {
      const found = receiptLine.get(idOf(line.goodsReceiptLineId));
      if (!found) throw new ValidationError({ [`lines.${index}.goodsReceiptLineId`]: ["This line is not on a goods receipt"] });
      if (line.taxGroupId === undefined) {
        if (!found.line.taxGroupId) return null;
        // A group that no longer exists must not bill the goods tax-free without a word.
        const received = taxGroupFrom(tables, found.line.taxGroupId);
        if (!received) throw new ValidationError({ [`lines.${index}.taxGroupId`]: ["The tax group these goods were received with no longer exists; choose one"] });
        return received;
      }
    }
    if (line.taxGroupId === undefined || line.taxGroupId === null) return null;
    const group = taxGroupFrom(tables, line.taxGroupId);
    if (!group) throw new ValidationError({ [`lines.${index}.taxGroupId`]: ["Unknown tax group"] });
    return group;
  });
  // G17: reverse charge — the supplier's invoice carries no tax; the business works it out on the price and accounts for it.
  const reverseCharge = input.reverseCharge ?? supplier.reverseCharge === true;
  if (reverseCharge && input.pricesIncludeTax === true) {
    throw new ValidationError({ pricesIncludeTax: ["A reverse-charge bill's prices carry no tax: switch off \"prices include tax\""] });
  }
  const amounts = purchaseDocumentAmounts(
    input.lines.map((line, index) => ({ quantity: line.quantity, unitPrice: line.unitPrice, group: groups[index]! })),
    { inclusive: input.pricesIncludeTax === true, rounding: settings.rounding, currency: settings.currency },
  );
  // What the supplier is owed: the price with its tax, or (reverse charge) the price alone.
  const owed = reverseCharge ? amounts.subtotal : amounts.total;
  const lines: SupplierBillLineRecord[] = input.lines.map((line, index) => {
    const worked = amounts.lines[index]!;
    const base = {
      _id: newId(),
      kind: line.kind,
      quantity: roundQuantity(line.quantity),
      // Posmic CG-37 (D-490): a pack's price per base unit at six places (the column's).
      unitPrice: packsOfBill[index] ? roundCost(line.unitPrice) : line.unitPrice,
      tax: worked.tax,
      taxable: worked.taxable,
      taxAmount: worked.taxAmount,
      total: reverseCharge ? worked.taxable : worked.total,
      creditedQuantity: 0,
      creditedTaxable: 0,
      creditedTax: 0,
    };
    if (line.kind === "charge") return { ...base, description: line.description, variantId: null };
    const { receipt, line: received } = receiptLine.get(idOf(line.goodsReceiptLineId))!;
    return {
      ...base,
      goodsReceiptId: receipt._id,
      goodsReceiptLineId: received._id,
      goodsReceiptNumber: receipt.number,
      productId: received.productId,
      variantId: received.variantId ?? null,
      description: goodsName(received),
      ...(received.sku ? { sku: received.sku } : {}),
      receivedUnitCost: received.unitCost,
      variance: billLineVariance({ taxable: worked.taxable, quantity: line.quantity, receivedUnitCost: received.unitCost }, settings.currency),
      ...(packsOfBill[index] ? { pack: packsOfBill[index]! } : {}),
    };
  });
  const varianceTotal = quantizeToCurrency(
    lines.reduce((sum, line) => sum + (line.variance ?? 0), 0),
    settings.currency,
  );
  const state = billPaymentState({ total: owed }, settings.currency);
  const kind: SupplierBillKind = lines.some((line) => line.kind === "goods") ? "receipts" : "direct";
  const number = await nextDocumentNumberFor("bill", { seedFrom: { column: supplierBills.number }, locationId: input.locationId });
  const receiptIds = [...new Set(receipts.map((receipt) => String(receipt._id)))];
  const doc: Omit<SupplierBillRecord, "createdAt" | "updatedAt"> = {
    _id: newId(),
    number,
    kind,
    supplierId: idOf(supplier.id),
    supplierName: supplier.name,
    locationId: idOf(input.locationId),
    ...(input.supplierReference ? { supplierReference: input.supplierReference.trim() } : {}),
    ...(referenceKey ? { supplierReferenceKey: referenceKey } : {}),
    billDate,
    dueDate,
    pricesIncludeTax: input.pricesIncludeTax === true,
    ...(reverseCharge ? { reverseCharge: true } : {}),
    currency: settings.currency,
    goodsReceiptIds: receiptIds,
    lines,
    subtotal: amounts.subtotal,
    taxTotal: amounts.taxTotal,
    total: owed,
    byRate: amounts.byRate,
    varianceTotal,
    paidAmount: 0,
    creditedAmount: 0,
    dueAmount: state.dueAmount,
    status: state.status,
    payments: [],
    credits: [],
    ...(input.note ? { note: input.note } : {}),
    createdBy: actorRef(actor),
    ...(input.requestKey ? { requestKey: input.requestKey } : {}),
  };

  let saved: SupplierBillRecord;
  try {
    saved = await withTransaction("purchasing.bill", async (tx) => {
      if (goodsIds.length > 0) {
        // The receipts as this transaction sees them: a bill or a return landing meanwhile conflicts and runs this again.
        const current = await readGoodsReceipts(tx, inArray(goodsReceipts._id, receiptIds));
        const billable = current.flatMap((receipt) =>
          receipt.lines.map((line) => ({
            id: String(line._id),
            supplierId: String(receipt.supplierId),
            locationId: String(receipt.locationId),
            reversed: receipt.status === "reversed",
            quantity: line.quantity,
            billedQuantity: line.billedQuantity,
            returnedQuantity: line.returnedQuantity,
          })),
        );
        let taken: Map<string, number>;
        try {
          taken = planBillGoods(
            billable,
            input.lines
              .map((line, index) => (line.kind === "goods" ? { goodsReceiptLineId: idOf(line.goodsReceiptLineId), quantity: line.quantity, index } : null))
              .filter((row): row is { goodsReceiptLineId: string; quantity: number; index: number } => row !== null),
            { supplierId: idOf(supplier.id), locationId: idOf(input.locationId) },
          );
        } catch (error) {
          throw asValidationError(error);
        }
        for (const receipt of current) {
          const touched = receipt.lines.filter((line) => taken.has(String(line._id)));
          if (touched.length === 0) continue;
          await setBilledQuantities(
            tx,
            receipt,
            new Map(touched.map((line) => [String(line._id), roundQuantity((line.billedQuantity ?? 0) + taken.get(String(line._id))!)])),
          );
        }
      }

      checkSupplierBill(doc);
      await insertBill(tx, doc);
      await adjustSupplierPayable(supplier.id, owed, { tx, currency: settings.currency });
      return (await readSupplierBill(doc._id, tx))!;
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      if (input.requestKey) {
        const winner = await billByRequestKey(input.requestKey);
        if (winner) return viewBill(winner, actor);
      }
      if (referenceKey) {
        const twin = await twinBill(supplier.id, referenceKey);
        if (twin) {
          throw new ConflictError(`This supplier's invoice ${input.supplierReference} is already recorded as ${twin.number}`, { billId: String(twin._id) });
        }
      }
    }
    throw error;
  }

  // accounting: bill
  await postSupplierBillSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "purchase",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `Recorded bill ${saved.number} from ${saved.supplierName}${saved.supplierReference ? ` (${saved.supplierReference})` : ""}`,
      after: { kind: "supplier_bill", billKind: saved.kind, total: saved.total, taxTotal: saved.taxTotal, varianceTotal: saved.varianceTotal },
    },
  });
  return viewBill(saved, actor);
}

// ---------------------------------------------------------------------------
// Void (a bill recorded by mistake)
// ---------------------------------------------------------------------------

/**
 * Undoes a bill recorded by mistake (a wrong price, the wrong supplier),
 * while nothing paid or credited it. In one transaction: the bill is claimed
 * (a compare-and-set on what made it voidable, so a payment or a return
 * landing meanwhile wins or loses cleanly), its goods go back to what their
 * receipts can still bill, the supplier's payable comes down by its total and
 * its invoice number is freed for the correct bill. The books get the mirror
 * of its journal, dated now. Once only; a second call answers the void bill.
 * Needs `accounting.reverse` and the bill's branch.
 */
export async function voidSupplierBill(id: string, input: { reason: string }, actor: PurchasingActor): Promise<SupplierBillView> {
  if (!hasPermission(actor.permissions, BILL_VOID_PERMISSION)) throw new AuthorizationError("You cannot void supplier bills");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the bill is voided"] });
  const current = await loadSupplierBill(id, actor);
  if (current.status === "void") return viewBill(current, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("You can only void bills of a branch you work at");
  }
  const refusal = billVoidRefusal(current);
  if (refusal) throw new ConflictError(refusal);
  const now = new Date();
  const voidedBy = actorColumns(actorRef(actor));

  const saved = await withTransaction("purchasing.bill.void", async (tx) => {
    const [claimedRow] = await tx
      .update(supplierBills)
      .set({ status: "void", dueAmount: 0, voidedAt: now, voidedByUserId: voidedBy.userId, voidedByName: voidedBy.name, voidReason: reason, supplierReferenceKey: null })
      .where(
        and(
          eq(supplierBills._id, current._id),
          ne(supplierBills.status, "void"),
          sql`not (${supplierBills.paidAmount} > 0)`,
          sql`not (${supplierBills.creditedAmount} > 0)`,
          notExists(
            tx
              .select({ one: sql`1` })
              .from(supplierBillLines)
              .where(and(eq(supplierBillLines.supplierBillId, supplierBills._id), gt(supplierBillLines.creditedQuantity, 0))),
          ),
        ),
      )
      .returning({ _id: supplierBills._id });
    if (!claimedRow) return null;
    const claimed = (await readSupplierBill(claimedRow._id, tx))!;

    // Its goods: what each receipt line can be billed for again.
    const released = new Map<string, Map<string, number>>();
    for (const line of claimed.lines) {
      if (line.kind !== "goods" || !line.goodsReceiptId || !line.goodsReceiptLineId) continue;
      const lines = released.get(String(line.goodsReceiptId)) ?? new Map<string, number>();
      lines.set(String(line.goodsReceiptLineId), roundQuantity((lines.get(String(line.goodsReceiptLineId)) ?? 0) + line.quantity));
      released.set(String(line.goodsReceiptId), lines);
    }
    for (const [receiptId, back] of released) {
      const [receipt] = await readGoodsReceipts(tx, eq(goodsReceipts._id, receiptId));
      if (!receipt) throw new ConflictError("A goods receipt this bill billed is missing");
      const billed = new Map<string, number>();
      for (const lineId of back.keys()) {
        const line = receipt.lines.find((entry) => String(entry._id) === lineId);
        const left = line ? roundQuantity((line.billedQuantity ?? 0) - back.get(lineId)!) : -1;
        if (left < 0) throw new ConflictError(`${receipt.number} shows less billed than this bill billed`);
        billed.set(lineId, left);
      }
      await setBilledQuantities(tx, receipt, billed);
    }
    await adjustSupplierPayable(claimed.supplierId, -claimed.total, { tx, currency: claimed.currency });
    return claimed;
  });
  if (!saved) {
    // Someone else got there first: voided it, or paid or credited it meanwhile.
    const fresh = await loadSupplierBill(id, actor);
    if (fresh.status === "void") return viewBill(fresh, actor);
    throw new ConflictError(billVoidRefusal(fresh) ?? "This bill was changed by someone else. Reload it and try again.");
  }

  // accounting: bill (voided: the mirror of its journal, dated now)
  await postSupplierBillSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "purchase",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      before: { status: current.status },
      after: { status: "void" },
      summary: `Voided bill ${saved.number} (${saved.total} ${saved.currency} from ${saved.supplierName}${saved.supplierReference ? `, ${saved.supplierReference}` : ""}): ${reason}`,
    },
  });
  return viewBill(saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getSupplierBill(id: string, viewer: PurchasingViewer): Promise<SupplierBillView> {
  return viewBill(await loadSupplierBill(id, viewer), viewer);
}

/** The bills the list's filters ask for, at the viewer's branches. */
async function supplierBillListFilter(query: SupplierBillListQuery, viewer: PurchasingViewer, today: string): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    branchCondition(viewer, supplierBills.locationId, query.location),
    withinWindow(supplierBills.billDate, await inventoryDateWindow(query.date)),
  ];
  if (query.status === "open") conditions.push(gt(supplierBills.dueAmount, 0));
  else if (query.status === "overdue") conditions.push(gt(supplierBills.dueAmount, 0), lt(supplierBills.dueDate, new Date(`${today}T00:00:00Z`)));
  else if (query.status !== "all") conditions.push(eq(supplierBills.status, query.status));
  if (query.supplierId) conditions.push(eq(supplierBills.supplierId, idOf(query.supplierId)));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(or(ilike(supplierBills.number, pattern), ilike(supplierBills.supplierName, pattern), ilike(supplierBills.supplierReference, pattern)));
  }
  return and(...conditions);
}

export async function listSupplierBills(query: SupplierBillListQuery, viewer: PurchasingViewer): Promise<ListResult<SupplierBillListRow>> {
  const { timezone: timeZone } = await businessContext();
  const now = new Date();
  const where = await supplierBillListFilter(query, viewer, businessDay(now, timeZone));
  const sort = listOrder(
    query,
    { number: naturalSortKey(supplierBills.number), supplier: naturalSortKey(supplierBills.supplierName), total: supplierBills.total, due: supplierBills.dueAmount, dueDate: supplierBills.dueDate },
    query.status === "open" || query.status === "overdue"
      ? [asc(supplierBills.dueDate), asc(supplierBills._id)]
      : [desc(supplierBills.billDate), desc(supplierBills._id)],
  );
  const [docs, [{ total }]] = await Promise.all([
    db
      .select({
        _id: supplierBills._id,
        number: supplierBills.number,
        kind: supplierBills.kind,
        supplierId: supplierBills.supplierId,
        supplierName: supplierBills.supplierName,
        locationId: supplierBills.locationId,
        supplierReference: supplierBills.supplierReference,
        billDate: supplierBills.billDate,
        dueDate: supplierBills.dueDate,
        total: supplierBills.total,
        dueAmount: supplierBills.dueAmount,
        currency: supplierBills.currency,
        status: supplierBills.status,
      })
      .from(supplierBills)
      .where(where)
      .orderBy(...sort)
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(supplierBills).where(where) as Promise<Array<{ total: number }>>,
  ]);
  const names = await locationNames(docs.map((doc) => doc.locationId));
  const rows = docs.map(
    (doc): SupplierBillListRow => ({
      id: doc._id,
      number: doc.number,
      kind: doc.kind,
      supplier: { id: doc.supplierId, name: doc.supplierName },
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
      billDate: doc.billDate.toISOString(),
      dueDate: doc.dueDate.toISOString(),
      overdue: isBillOverdue(doc, now, timeZone),
      total: doc.total,
      dueAmount: doc.dueAmount,
      currency: doc.currency,
      status: doc.status,
    }),
  );
  return listResult(rows, query.page, query.limit, total);
}

/** A supplier's bills with something left to pay that this viewer may see, oldest due first: the payment form's list. */
export async function openSupplierBills(supplierId: string, viewer: PurchasingViewer): Promise<SupplierBillListRow[]> {
  if (!OBJECT_ID.test(supplierId)) return [];
  const result = await listSupplierBills({ page: 1, limit: 100, status: "open", supplierId }, viewer);
  return result.items;
}
