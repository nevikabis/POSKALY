import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the sales domain's tables, read by `db.query`. See ./index.ts
 * for the rules every part follows.
 *
 * Each parent names its child tables, so one query reads a whole Mongo
 * document back (`db.query.sales.findFirst({ with: { lines: { with: { taxes:
 * true, batches: true } }, tenders: true } })`); order the children by
 * `position`. A relation into another domain's table (a sale's customer, a
 * line's product) sits beside its foreign key: named after its column
 * without `Id` (`customer`, `product`, `location`, `cashier`), or with `User`
 * for a user column that has no `Id` (`voidedByUser`, `byUser`). A line's
 * unit, tax group and tax rates have no foreign key, so no relation either.
 */
export const salesRelations = defineRelationsPart(schema, (r) => ({
  sales: {
    lines: r.many.saleLines({ from: r.sales._id, to: r.saleLines.saleId }),
    combos: r.many.saleCombos({ from: r.sales._id, to: r.saleCombos.saleId }),
    tenders: r.many.saleTenders({ from: r.sales._id, to: r.saleTenders.saleId }),
    registerSession: r.one.registerSessions({ from: r.sales.registerSessionId, to: r.registerSessions._id }),
    returns: r.many.saleReturns({ from: r.sales._id, to: r.saleReturns.saleId }),
    kioskOrder: r.one.kioskOrders({ from: r.sales.kioskOrderId, to: r.kioskOrders._id }),
    location: r.one.locations({ from: r.sales.locationId, to: r.locations._id, optional: false }),
    register: r.one.registers({ from: r.sales.registerId, to: r.registers._id }),
    cashier: r.one.users({ from: r.sales.cashierId, to: r.users.id, optional: false }),
    salesperson: r.one.users({ from: r.sales.salespersonId, to: r.users.id }),
    customer: r.one.customers({ from: r.sales.customerId, to: r.customers._id }),
    voidedByUser: r.one.users({ from: r.sales.voidedBy, to: r.users.id }),
    enteredByUser: r.one.users({ from: r.sales.enteredBy, to: r.users.id }),
    quotation: r.one.quotations({ from: r.sales.quotationId, to: r.quotations._id }),
    draft: r.one.saleDrafts({ from: r.sales.draftId, to: r.saleDrafts._id }),
  },
  saleDrafts: {
    lines: r.many.saleDraftLines({ from: r.saleDrafts._id, to: r.saleDraftLines.draftId }),
    location: r.one.locations({ from: r.saleDrafts.locationId, to: r.locations._id, optional: false }),
    register: r.one.registers({ from: r.saleDrafts.registerId, to: r.registers._id }),
    customer: r.one.customers({ from: r.saleDrafts.customerId, to: r.customers._id }),
    sale: r.one.sales({ from: r.saleDrafts._id, to: r.sales.draftId }),
  },
  saleDraftLines: {
    draft: r.one.saleDrafts({ from: r.saleDraftLines.draftId, to: r.saleDrafts._id, optional: false }),
    product: r.one.products({ from: r.saleDraftLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.saleDraftLines.variantId, to: r.productVariants._id }),
  },
  quotations: {
    lines: r.many.quotationLines({ from: r.quotations._id, to: r.quotationLines.quotationId }),
    location: r.one.locations({ from: r.quotations.locationId, to: r.locations._id, optional: false }),
    customer: r.one.customers({ from: r.quotations.customerId, to: r.customers._id }),
    salesperson: r.one.users({ from: r.quotations.salespersonId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.quotations.createdBy, to: r.users.id, optional: false }),
    approvedByUser: r.one.users({ from: r.quotations.approvedBy, to: r.users.id }),
    convertedSale: r.one.sales({ from: r.quotations.convertedSaleId, to: r.sales._id }),
  },
  quotationLines: {
    quotation: r.one.quotations({ from: r.quotationLines.quotationId, to: r.quotations._id, optional: false }),
    product: r.one.products({ from: r.quotationLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.quotationLines.variantId, to: r.productVariants._id }),
  },
  kiosks: {
    location: r.one.locations({ from: r.kiosks.locationId, to: r.locations._id, optional: false }),
    createdByUser: r.one.users({ from: r.kiosks.createdBy, to: r.users.id }),
    orders: r.many.kioskOrders({ from: r.kiosks._id, to: r.kioskOrders.kioskId }),
  },
  kioskOrders: {
    lines: r.many.kioskOrderLines({ from: r.kioskOrders._id, to: r.kioskOrderLines.orderId }),
    kiosk: r.one.kiosks({ from: r.kioskOrders.kioskId, to: r.kiosks._id, optional: false }),
    location: r.one.locations({ from: r.kioskOrders.locationId, to: r.locations._id, optional: false }),
    sale: r.one.sales({ from: r.kioskOrders.saleId, to: r.sales._id }),
    claimedByUser: r.one.users({ from: r.kioskOrders.claimedBy, to: r.users.id }),
    claimedRegister: r.one.registers({ from: r.kioskOrders.claimedRegisterId, to: r.registers._id }),
    handedOverByUser: r.one.users({ from: r.kioskOrders.handedOverBy, to: r.users.id }),
    cancelledByUser: r.one.users({ from: r.kioskOrders.cancelledBy, to: r.users.id }),
  },
  kioskOrderLines: {
    order: r.one.kioskOrders({ from: r.kioskOrderLines.orderId, to: r.kioskOrders._id, optional: false }),
    product: r.one.products({ from: r.kioskOrderLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.kioskOrderLines.variantId, to: r.productVariants._id }),
  },
  saleCombos: {
    sale: r.one.sales({ from: r.saleCombos.saleId, to: r.sales._id, optional: false }),
    lines: r.many.saleLines({ from: r.saleCombos._id, to: r.saleLines.comboId }),
    product: r.one.products({ from: r.saleCombos.productId, to: r.products._id, optional: false }),
  },
  saleLines: {
    sale: r.one.sales({ from: r.saleLines.saleId, to: r.sales._id, optional: false }),
    taxes: r.many.saleLineTaxes({ from: r.saleLines._id, to: r.saleLineTaxes.saleLineId }),
    batches: r.many.saleLineBatches({ from: r.saleLines._id, to: r.saleLineBatches.saleLineId }),
    product: r.one.products({ from: r.saleLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.saleLines.variantId, to: r.productVariants._id }),
    combo: r.one.saleCombos({ from: r.saleLines.comboId, to: r.saleCombos._id }),
    draftLine: r.one.saleDraftLines({ from: r.saleLines.draftLineId, to: r.saleDraftLines._id }),
  },
  saleLineTaxes: {
    line: r.one.saleLines({ from: r.saleLineTaxes.saleLineId, to: r.saleLines._id, optional: false }),
  },
  saleLineBatches: {
    line: r.one.saleLines({ from: r.saleLineBatches.saleLineId, to: r.saleLines._id, optional: false }),
  },
  saleTenders: {
    sale: r.one.sales({ from: r.saleTenders.saleId, to: r.sales._id, optional: false }),
    registerSession: r.one.registerSessions({ from: r.saleTenders.sessionId, to: r.registerSessions._id }),
    collectedByUser: r.one.users({ from: r.saleTenders.collectedBy, to: r.users.id }),
  },

  saleReturns: {
    sale: r.one.sales({ from: r.saleReturns.saleId, to: r.sales._id, optional: false }),
    exchangeSale: r.one.sales({ from: r.saleReturns.exchangeSaleId, to: r.sales._id }),
    registerSession: r.one.registerSessions({ from: r.saleReturns.registerSessionId, to: r.registerSessions._id }),
    lines: r.many.saleReturnLines({ from: r.saleReturns._id, to: r.saleReturnLines.returnId }),
    balanceRefunds: r.many.saleReturnBalanceRefunds({ from: r.saleReturns._id, to: r.saleReturnBalanceRefunds.returnId }),
    exchangeSettlements: r.many.saleReturnExchangeSettlements({
      from: r.saleReturns._id,
      to: r.saleReturnExchangeSettlements.returnId,
    }),
    location: r.one.locations({ from: r.saleReturns.locationId, to: r.locations._id, optional: false }),
    register: r.one.registers({ from: r.saleReturns.registerId, to: r.registers._id }),
    cashier: r.one.users({ from: r.saleReturns.cashierId, to: r.users.id, optional: false }),
    salesperson: r.one.users({ from: r.saleReturns.salespersonId, to: r.users.id }),
    customer: r.one.customers({ from: r.saleReturns.customerId, to: r.customers._id }),
    refundStoreCreditTransaction: r.one.storeCreditTransactions({
      from: r.saleReturns.refundStoreCreditTransactionId,
      to: r.storeCreditTransactions._id,
    }),
  },
  saleReturnLines: {
    saleReturn: r.one.saleReturns({ from: r.saleReturnLines.returnId, to: r.saleReturns._id, optional: false }),
    saleLine: r.one.saleLines({ from: r.saleReturnLines.saleLineId, to: r.saleLines._id, optional: false }),
    batches: r.many.saleReturnLineBatches({ from: r.saleReturnLines._id, to: r.saleReturnLineBatches.returnLineId }),
    product: r.one.products({ from: r.saleReturnLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.saleReturnLines.variantId, to: r.productVariants._id }),
  },
  saleReturnLineBatches: {
    line: r.one.saleReturnLines({ from: r.saleReturnLineBatches.returnLineId, to: r.saleReturnLines._id, optional: false }),
  },
  saleReturnBalanceRefunds: {
    saleReturn: r.one.saleReturns({ from: r.saleReturnBalanceRefunds.returnId, to: r.saleReturns._id, optional: false }),
  },
  saleReturnExchangeSettlements: {
    saleReturn: r.one.saleReturns({ from: r.saleReturnExchangeSettlements.returnId, to: r.saleReturns._id, optional: false }),
    registerSession: r.one.registerSessions({
      from: r.saleReturnExchangeSettlements.registerSessionId,
      to: r.registerSessions._id,
    }),
    byUser: r.one.users({ from: r.saleReturnExchangeSettlements.by, to: r.users.id, optional: false }),
    storeCreditTransaction: r.one.storeCreditTransactions({
      from: r.saleReturnExchangeSettlements.storeCreditTransactionId,
      to: r.storeCreditTransactions._id,
    }),
  },

  registerSessions: {
    cashEvents: r.many.registerCashEvents({ from: r.registerSessions._id, to: r.registerCashEvents.registerSessionId }),
    closing: r.one.registerSessionClosings({ from: r.registerSessions._id, to: r.registerSessionClosings.registerSessionId }),
    sales: r.many.sales({ from: r.registerSessions._id, to: r.sales.registerSessionId }),
    register: r.one.registers({ from: r.registerSessions.registerId, to: r.registers._id, optional: false }),
    location: r.one.locations({ from: r.registerSessions.locationId, to: r.locations._id, optional: false }),
    openedByUser: r.one.users({ from: r.registerSessions.openedBy, to: r.users.id, optional: false }),
    closedByUser: r.one.users({ from: r.registerSessions.closedBy, to: r.users.id }),
  },
  registerCashEvents: {
    registerSession: r.one.registerSessions({
      from: r.registerCashEvents.registerSessionId,
      to: r.registerSessions._id,
      optional: false,
    }),
    sale: r.one.sales({ from: r.registerCashEvents.saleId, to: r.sales._id }),
    saleReturn: r.one.saleReturns({ from: r.registerCashEvents.returnId, to: r.saleReturns._id }),
    byUser: r.one.users({ from: r.registerCashEvents.by, to: r.users.id, optional: false }),
  },
  registerSessionClosings: {
    registerSession: r.one.registerSessions({
      from: r.registerSessionClosings.registerSessionId,
      to: r.registerSessions._id,
      optional: false,
    }),
    approvedByUser: r.one.users({ from: r.registerSessionClosings.approvedBy, to: r.users.id }),
  },

  giftCards: {
    transactions: r.many.giftCardTransactions({ from: r.giftCards._id, to: r.giftCardTransactions.giftCardId }),
    issuedSale: r.one.sales({ from: r.giftCards.issuedSaleId, to: r.sales._id }),
    issuedSaleLine: r.one.saleLines({ from: r.giftCards.issuedSaleLineId, to: r.saleLines._id }),
    issuedByUser: r.one.users({ from: r.giftCards.issuedBy, to: r.users.id }),
    location: r.one.locations({ from: r.giftCards.locationId, to: r.locations._id }),
    customer: r.one.customers({ from: r.giftCards.customerId, to: r.customers._id }),
    voidedByUser: r.one.users({ from: r.giftCards.voidedBy, to: r.users.id }),
    blockedByUser: r.one.users({ from: r.giftCards.blockedBy, to: r.users.id }),
  },
  giftCardTransactions: {
    giftCard: r.one.giftCards({ from: r.giftCardTransactions.giftCardId, to: r.giftCards._id, optional: false }),
    sale: r.one.sales({ from: r.giftCardTransactions.saleId, to: r.sales._id }),
    saleLine: r.one.saleLines({ from: r.giftCardTransactions.saleLineId, to: r.saleLines._id }),
    saleReturn: r.one.saleReturns({ from: r.giftCardTransactions.returnId, to: r.saleReturns._id }),
    location: r.one.locations({ from: r.giftCardTransactions.locationId, to: r.locations._id }),
    storeCreditCustomer: r.one.customers({ from: r.giftCardTransactions.storeCreditCustomerId, to: r.customers._id }),
    byUser: r.one.users({ from: r.giftCardTransactions.by, to: r.users.id }),
  },

  loyaltyTransactions: {
    sale: r.one.sales({ from: r.loyaltyTransactions.saleId, to: r.sales._id }),
    saleReturn: r.one.saleReturns({ from: r.loyaltyTransactions.returnId, to: r.saleReturns._id }),
    customer: r.one.customers({ from: r.loyaltyTransactions.customerId, to: r.customers._id, optional: false }),
    location: r.one.locations({ from: r.loyaltyTransactions.locationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.loyaltyTransactions.by, to: r.users.id }),
  },

  customerReceipts: {
    allocations: r.many.customerReceiptAllocations({ from: r.customerReceipts._id, to: r.customerReceiptAllocations.receiptId }),
    refunds: r.many.customerAdvanceRefunds({ from: r.customerReceipts._id, to: r.customerAdvanceRefunds.receiptId }),
    registerSession: r.one.registerSessions({ from: r.customerReceipts.registerSessionId, to: r.registerSessions._id }),
    customer: r.one.customers({ from: r.customerReceipts.customerId, to: r.customers._id, optional: false }),
    location: r.one.locations({ from: r.customerReceipts.locationId, to: r.locations._id, optional: false }),
    register: r.one.registers({ from: r.customerReceipts.registerId, to: r.registers._id }),
    account: r.one.ledgerAccounts({ from: r.customerReceipts.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.customerReceipts.accountLocationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.customerReceipts.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.customerReceipts.createdByUserId, to: r.users.id }),
  },
  customerReceiptAllocations: {
    receipt: r.one.customerReceipts({ from: r.customerReceiptAllocations.receiptId, to: r.customerReceipts._id, optional: false }),
    sale: r.one.sales({ from: r.customerReceiptAllocations.saleId, to: r.sales._id }),
    openingDue: r.one.openingDues({ from: r.customerReceiptAllocations.openingDueId, to: r.openingDues._id }),
    location: r.one.locations({ from: r.customerReceiptAllocations.locationId, to: r.locations._id, optional: false }),
    byUser: r.one.users({ from: r.customerReceiptAllocations.byUserId, to: r.users.id }),
  },
  customerAdvanceRefunds: {
    receipt: r.one.customerReceipts({ from: r.customerAdvanceRefunds.receiptId, to: r.customerReceipts._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.customerAdvanceRefunds.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.customerAdvanceRefunds.accountLocationId, to: r.locations._id }),
    byUser: r.one.users({ from: r.customerAdvanceRefunds.byUserId, to: r.users.id }),
    reversedByUser: r.one.users({ from: r.customerAdvanceRefunds.reversedByUserId, to: r.users.id }),
  },
  customerWriteOffs: {
    lines: r.many.customerWriteOffLines({ from: r.customerWriteOffs._id, to: r.customerWriteOffLines.writeOffId }),
    receipt: r.one.customerReceipts({ from: r.customerWriteOffs.receiptId, to: r.customerReceipts._id }),
    customer: r.one.customers({ from: r.customerWriteOffs.customerId, to: r.customers._id, optional: false }),
    reversedByUser: r.one.users({ from: r.customerWriteOffs.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.customerWriteOffs.createdByUserId, to: r.users.id }),
  },
  customerWriteOffLines: {
    writeOff: r.one.customerWriteOffs({ from: r.customerWriteOffLines.writeOffId, to: r.customerWriteOffs._id, optional: false }),
    sale: r.one.sales({ from: r.customerWriteOffLines.saleId, to: r.sales._id }),
    openingDue: r.one.openingDues({ from: r.customerWriteOffLines.openingDueId, to: r.openingDues._id }),
    location: r.one.locations({ from: r.customerWriteOffLines.locationId, to: r.locations._id, optional: false }),
  },
}));
