import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the stock domain's tables, read by `db.query`. See ./index.ts
 * for the rules every part follows.
 *
 * A child table's relation is named after the Mongo array it replaces
 * (`lines`, `items`, `payments`, `allocations`, `billed`, …), so
 * `with: { lines: true }` hands back the shape the embedded document had.
 * Order the children by `position` (`with: { lines: { orderBy: { position: "asc" } } }`):
 * a relation has no order of its own.
 *
 * A relation into another domain's table is named after its column without
 * `Id` (`product`, `variant`, `location`, `supplier`, `account`,
 * `openingDue`), and an actor's user after its field (`createdByUser`,
 * `byUser`); each has its foreign key.
 */
export const stockRelations = defineRelationsPart(schema, (r) => ({
  stockLevels: {
    product: r.one.products({ from: r.stockLevels.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockLevels.variantId, to: r.productVariants._id }),
    location: r.one.locations({ from: r.stockLevels.locationId, to: r.locations._id, optional: false }),
  },
  stockMovements: {
    product: r.one.products({ from: r.stockMovements.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockMovements.variantId, to: r.productVariants._id }),
    location: r.one.locations({ from: r.stockMovements.locationId, to: r.locations._id, optional: false }),
    actorUser: r.one.users({ from: r.stockMovements.actorUserId, to: r.users.id }),
  },
  stockBatches: {
    product: r.one.products({ from: r.stockBatches.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockBatches.variantId, to: r.productVariants._id }),
    location: r.one.locations({ from: r.stockBatches.locationId, to: r.locations._id, optional: false }),
  },
  // CRM 2 (docs/CRM_PLAN.md P34–P37, S2).
  stockSerials: {
    product: r.one.products({ from: r.stockSerials.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockSerials.variantId, to: r.productVariants._id }),
    location: r.one.locations({ from: r.stockSerials.locationId, to: r.locations._id }),
    customer: r.one.customers({ from: r.stockSerials.customerId, to: r.customers._id }),
    sale: r.one.sales({ from: r.stockSerials.saleId, to: r.sales._id }),
    events: r.many.stockSerialEvents({ from: r.stockSerials._id, to: r.stockSerialEvents.serialId }),
  },
  stockSerialEvents: {
    serial: r.one.stockSerials({ from: r.stockSerialEvents.serialId, to: r.stockSerials._id, optional: false }),
    fromLocation: r.one.locations({ from: r.stockSerialEvents.fromLocationId, to: r.locations._id }),
    toLocation: r.one.locations({ from: r.stockSerialEvents.toLocationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.stockSerialEvents.byUserId, to: r.users.id }),
  },

  stockAdjustments: {
    lines: r.many.stockAdjustmentLines({ from: r.stockAdjustments._id, to: r.stockAdjustmentLines.stockAdjustmentId }),
    location: r.one.locations({ from: r.stockAdjustments.locationId, to: r.locations._id, optional: false }),
    requestedByUser: r.one.users({ from: r.stockAdjustments.requestedByUserId, to: r.users.id }),
    decidedByUser: r.one.users({ from: r.stockAdjustments.decidedByUserId, to: r.users.id }),
  },
  stockAdjustmentLines: {
    adjustment: r.one.stockAdjustments({
      from: r.stockAdjustmentLines.stockAdjustmentId,
      to: r.stockAdjustments._id,
      optional: false,
    }),
    product: r.one.products({ from: r.stockAdjustmentLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockAdjustmentLines.variantId, to: r.productVariants._id }),
  },

  stockCounts: {
    lines: r.many.stockCountLines({ from: r.stockCounts._id, to: r.stockCountLines.stockCountId }),
    /** The adjustment the approval wrote; none when nothing differed. */
    adjustment: r.one.stockAdjustments({ from: r.stockCounts.adjustmentId, to: r.stockAdjustments._id }),
    location: r.one.locations({ from: r.stockCounts.locationId, to: r.locations._id, optional: false }),
    startedByUser: r.one.users({ from: r.stockCounts.startedByUserId, to: r.users.id }),
    submittedByUser: r.one.users({ from: r.stockCounts.submittedByUserId, to: r.users.id }),
    decidedByUser: r.one.users({ from: r.stockCounts.decidedByUserId, to: r.users.id }),
  },
  stockCountLines: {
    count: r.one.stockCounts({ from: r.stockCountLines.stockCountId, to: r.stockCounts._id, optional: false }),
    product: r.one.products({ from: r.stockCountLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.stockCountLines.variantId, to: r.productVariants._id }),
    countedByUser: r.one.users({ from: r.stockCountLines.countedByUserId, to: r.users.id }),
  },

  transfers: {
    items: r.many.transferItems({ from: r.transfers._id, to: r.transferItems.transferId }),
    fromLocation: r.one.locations({ from: r.transfers.fromLocationId, to: r.locations._id, optional: false }),
    toLocation: r.one.locations({ from: r.transfers.toLocationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.transfers.createdByUserId, to: r.users.id }),
  },
  transferItems: {
    transfer: r.one.transfers({ from: r.transferItems.transferId, to: r.transfers._id, optional: false }),
    product: r.one.products({ from: r.transferItems.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.transferItems.variantId, to: r.productVariants._id }),
  },

  purchaseOrders: {
    lines: r.many.purchaseOrderLines({ from: r.purchaseOrders._id, to: r.purchaseOrderLines.purchaseOrderId }),
    goodsReceipts: r.many.goodsReceipts({ from: r.purchaseOrders._id, to: r.goodsReceipts.purchaseOrderId }),
    supplier: r.one.suppliers({ from: r.purchaseOrders.supplierId, to: r.suppliers._id, optional: false }),
    location: r.one.locations({ from: r.purchaseOrders.locationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.purchaseOrders.createdByUserId, to: r.users.id }),
    sentByUser: r.one.users({ from: r.purchaseOrders.sentByUserId, to: r.users.id }),
  },
  purchaseOrderLines: {
    purchaseOrder: r.one.purchaseOrders({
      from: r.purchaseOrderLines.purchaseOrderId,
      to: r.purchaseOrders._id,
      optional: false,
    }),
    product: r.one.products({ from: r.purchaseOrderLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.purchaseOrderLines.variantId, to: r.productVariants._id }),
  },

  goodsReceipts: {
    lines: r.many.goodsReceiptLines({ from: r.goodsReceipts._id, to: r.goodsReceiptLines.goodsReceiptId }),
    purchaseOrder: r.one.purchaseOrders({ from: r.goodsReceipts.purchaseOrderId, to: r.purchaseOrders._id }),
    /** The bills that bill it (`supplier_bills.goodsReceiptIds`). */
    supplierBills: r.many.supplierBills({
      from: r.goodsReceipts._id.through(r.supplierBillGoodsReceipts.goodsReceiptId),
      to: r.supplierBills._id.through(r.supplierBillGoodsReceipts.supplierBillId),
    }),
    purchaseReturns: r.many.purchaseReturns({ from: r.goodsReceipts._id, to: r.purchaseReturns.goodsReceiptId }),
    supplier: r.one.suppliers({ from: r.goodsReceipts.supplierId, to: r.suppliers._id, optional: false }),
    location: r.one.locations({ from: r.goodsReceipts.locationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.goodsReceipts.createdByUserId, to: r.users.id }),
    reversedByUser: r.one.users({ from: r.goodsReceipts.reversedByUserId, to: r.users.id }),
  },
  goodsReceiptLines: {
    goodsReceipt: r.one.goodsReceipts({
      from: r.goodsReceiptLines.goodsReceiptId,
      to: r.goodsReceipts._id,
      optional: false,
    }),
    purchaseOrderLine: r.one.purchaseOrderLines({
      from: r.goodsReceiptLines.purchaseOrderLineId,
      to: r.purchaseOrderLines._id,
    }),
    product: r.one.products({ from: r.goodsReceiptLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.goodsReceiptLines.variantId, to: r.productVariants._id }),
  },

  supplierBills: {
    lines: r.many.supplierBillLines({ from: r.supplierBills._id, to: r.supplierBillLines.supplierBillId }),
    payments: r.many.supplierBillPayments({ from: r.supplierBills._id, to: r.supplierBillPayments.supplierBillId }),
    credits: r.many.supplierBillCredits({ from: r.supplierBills._id, to: r.supplierBillCredits.supplierBillId }),
    /** `goodsReceiptIds`, as the receipts themselves. */
    goodsReceipts: r.many.goodsReceipts({
      from: r.supplierBills._id.through(r.supplierBillGoodsReceipts.supplierBillId),
      to: r.goodsReceipts._id.through(r.supplierBillGoodsReceipts.goodsReceiptId),
    }),
    supplier: r.one.suppliers({ from: r.supplierBills.supplierId, to: r.suppliers._id, optional: false }),
    location: r.one.locations({ from: r.supplierBills.locationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.supplierBills.createdByUserId, to: r.users.id }),
    voidedByUser: r.one.users({ from: r.supplierBills.voidedByUserId, to: r.users.id }),
  },
  supplierBillLines: {
    bill: r.one.supplierBills({ from: r.supplierBillLines.supplierBillId, to: r.supplierBills._id, optional: false }),
    goodsReceipt: r.one.goodsReceipts({ from: r.supplierBillLines.goodsReceiptId, to: r.goodsReceipts._id }),
    goodsReceiptLine: r.one.goodsReceiptLines({
      from: r.supplierBillLines.goodsReceiptLineId,
      to: r.goodsReceiptLines._id,
    }),
    product: r.one.products({ from: r.supplierBillLines.productId, to: r.products._id }),
    variant: r.one.productVariants({ from: r.supplierBillLines.variantId, to: r.productVariants._id }),
  },
  supplierBillPayments: {
    bill: r.one.supplierBills({ from: r.supplierBillPayments.supplierBillId, to: r.supplierBills._id, optional: false }),
    payment: r.one.supplierPayments({
      from: r.supplierBillPayments.paymentId,
      to: r.supplierPayments._id,
      optional: false,
    }),
  },
  supplierBillCredits: {
    bill: r.one.supplierBills({ from: r.supplierBillCredits.supplierBillId, to: r.supplierBills._id, optional: false }),
    purchaseReturn: r.one.purchaseReturns({
      from: r.supplierBillCredits.purchaseReturnId,
      to: r.purchaseReturns._id,
      optional: false,
    }),
  },

  supplierPayments: {
    allocations: r.many.supplierPaymentAllocations({
      from: r.supplierPayments._id,
      to: r.supplierPaymentAllocations.supplierPaymentId,
    }),
    refunds: r.many.supplierPaymentRefunds({ from: r.supplierPayments._id, to: r.supplierPaymentRefunds.supplierPaymentId }),
    supplier: r.one.suppliers({ from: r.supplierPayments.supplierId, to: r.suppliers._id, optional: false }),
    location: r.one.locations({ from: r.supplierPayments.locationId, to: r.locations._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.supplierPayments.accountId, to: r.ledgerAccounts._id }),
    accountLocation: r.one.locations({ from: r.supplierPayments.accountLocationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.supplierPayments.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.supplierPayments.createdByUserId, to: r.users.id }),
  },
  supplierPaymentAllocations: {
    payment: r.one.supplierPayments({
      from: r.supplierPaymentAllocations.supplierPaymentId,
      to: r.supplierPayments._id,
      optional: false,
    }),
    /** None when it pays an opening due instead. */
    bill: r.one.supplierBills({ from: r.supplierPaymentAllocations.billId, to: r.supplierBills._id }),
    openingDue: r.one.openingDues({ from: r.supplierPaymentAllocations.openingDueId, to: r.openingDues._id }),
    location: r.one.locations({ from: r.supplierPaymentAllocations.locationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.supplierPaymentAllocations.byUserId, to: r.users.id }),
  },
  supplierPaymentRefunds: {
    payment: r.one.supplierPayments({
      from: r.supplierPaymentRefunds.supplierPaymentId,
      to: r.supplierPayments._id,
      optional: false,
    }),
    account: r.one.ledgerAccounts({ from: r.supplierPaymentRefunds.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.supplierPaymentRefunds.accountLocationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.supplierPaymentRefunds.byUserId, to: r.users.id }),
  },

  purchaseReturns: {
    lines: r.many.purchaseReturnLines({ from: r.purchaseReturns._id, to: r.purchaseReturnLines.purchaseReturnId }),
    appliedToBills: r.many.purchaseReturnApplications({
      from: r.purchaseReturns._id,
      to: r.purchaseReturnApplications.purchaseReturnId,
    }),
    refunds: r.many.purchaseReturnRefunds({ from: r.purchaseReturns._id, to: r.purchaseReturnRefunds.purchaseReturnId }),
    goodsReceipt: r.one.goodsReceipts({ from: r.purchaseReturns.goodsReceiptId, to: r.goodsReceipts._id, optional: false }),
    supplier: r.one.suppliers({ from: r.purchaseReturns.supplierId, to: r.suppliers._id, optional: false }),
    location: r.one.locations({ from: r.purchaseReturns.locationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.purchaseReturns.createdByUserId, to: r.users.id }),
  },
  purchaseReturnLines: {
    purchaseReturn: r.one.purchaseReturns({
      from: r.purchaseReturnLines.purchaseReturnId,
      to: r.purchaseReturns._id,
      optional: false,
    }),
    billed: r.many.purchaseReturnBilledParts({
      from: r.purchaseReturnLines._id,
      to: r.purchaseReturnBilledParts.purchaseReturnLineId,
    }),
    goodsReceiptLine: r.one.goodsReceiptLines({
      from: r.purchaseReturnLines.goodsReceiptLineId,
      to: r.goodsReceiptLines._id,
      optional: false,
    }),
    product: r.one.products({ from: r.purchaseReturnLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.purchaseReturnLines.variantId, to: r.productVariants._id }),
  },
  purchaseReturnBilledParts: {
    line: r.one.purchaseReturnLines({
      from: r.purchaseReturnBilledParts.purchaseReturnLineId,
      to: r.purchaseReturnLines._id,
      optional: false,
    }),
    bill: r.one.supplierBills({ from: r.purchaseReturnBilledParts.billId, to: r.supplierBills._id, optional: false }),
    billLine: r.one.supplierBillLines({
      from: r.purchaseReturnBilledParts.billLineId,
      to: r.supplierBillLines._id,
      optional: false,
    }),
  },
  purchaseReturnApplications: {
    purchaseReturn: r.one.purchaseReturns({
      from: r.purchaseReturnApplications.purchaseReturnId,
      to: r.purchaseReturns._id,
      optional: false,
    }),
    bill: r.one.supplierBills({ from: r.purchaseReturnApplications.billId, to: r.supplierBills._id, optional: false }),
    location: r.one.locations({ from: r.purchaseReturnApplications.locationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.purchaseReturnApplications.byUserId, to: r.users.id }),
  },
  purchaseReturnRefunds: {
    purchaseReturn: r.one.purchaseReturns({
      from: r.purchaseReturnRefunds.purchaseReturnId,
      to: r.purchaseReturns._id,
      optional: false,
    }),
    account: r.one.ledgerAccounts({ from: r.purchaseReturnRefunds.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.purchaseReturnRefunds.accountLocationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.purchaseReturnRefunds.byUserId, to: r.users.id }),
  },
}));
