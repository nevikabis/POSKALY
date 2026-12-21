import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the parties domain's tables, read by `db.query`. See ./index.ts
 * for the rules every part follows.
 *
 * Those that reach another domain, each beside its foreign key:
 * - customers.createdLocation → locations (`created_location_id`)
 * - customers.createdByUser, suppliers.createdByUser → users (`created_by`)
 * - customerNotes.author, supplierNotes.author → users (`author_id`)
 * - storeCreditTransactions.sale → sales, .saleReturn → saleReturns (as the
 *   sales domain names a `return_id` relation)
 */
export const partiesRelations = defineRelationsPart(schema, (r) => ({
  customerGroups: {
    customers: r.many.customers({ from: r.customerGroups._id, to: r.customers.groupId }),
  },
  customers: {
    group: r.one.customerGroups({ from: r.customers.groupId, to: r.customerGroups._id }),
    searchKeys: r.many.customerSearchKeys({ from: r.customers._id, to: r.customerSearchKeys.customerId }),
    notes: r.many.customerNotes({ from: r.customers._id, to: r.customerNotes.customerId }),
    storeCreditAccounts: r.many.storeCreditAccounts({ from: r.customers._id, to: r.storeCreditAccounts.customerId }),
    storeCreditTransactions: r.many.storeCreditTransactions({
      from: r.customers._id,
      to: r.storeCreditTransactions.customerId,
    }),
    createdByUser: r.one.users({ from: r.customers.createdBy, to: r.users.id }),
    createdLocation: r.one.locations({ from: r.customers.createdLocationId, to: r.locations._id }),
    consentEvents: r.many.customerConsentEvents({ from: r.customers._id, to: r.customerConsentEvents.customerId }),
    branchStats: r.many.customerBranchStats({ from: r.customers._id, to: r.customerBranchStats.customerId }),
  },
  customerConsentEvents: {
    customer: r.one.customers({ from: r.customerConsentEvents.customerId, to: r.customers._id, optional: false }),
    byUser: r.one.users({ from: r.customerConsentEvents.byUserId, to: r.users.id }),
  },
  customerBranchStats: {
    customer: r.one.customers({ from: r.customerBranchStats.customerId, to: r.customers._id, optional: false }),
    location: r.one.locations({ from: r.customerBranchStats.locationId, to: r.locations._id, optional: false }),
  },
  customerSearchKeys: {
    customer: r.one.customers({ from: r.customerSearchKeys.customerId, to: r.customers._id, optional: false }),
  },
  customerNotes: {
    customer: r.one.customers({ from: r.customerNotes.customerId, to: r.customers._id, optional: false }),
    author: r.one.users({ from: r.customerNotes.authorId, to: r.users.id, optional: false }),
  },
  suppliers: {
    searchKeys: r.many.supplierSearchKeys({ from: r.suppliers._id, to: r.supplierSearchKeys.supplierId }),
    notes: r.many.supplierNotes({ from: r.suppliers._id, to: r.supplierNotes.supplierId }),
    createdByUser: r.one.users({ from: r.suppliers.createdBy, to: r.users.id }),
  },
  supplierSearchKeys: {
    supplier: r.one.suppliers({ from: r.supplierSearchKeys.supplierId, to: r.suppliers._id, optional: false }),
  },
  supplierNotes: {
    supplier: r.one.suppliers({ from: r.supplierNotes.supplierId, to: r.suppliers._id, optional: false }),
    author: r.one.users({ from: r.supplierNotes.authorId, to: r.users.id, optional: false }),
  },
  storeCreditAccounts: {
    customer: r.one.customers({ from: r.storeCreditAccounts.customerId, to: r.customers._id, optional: false }),
    transactions: r.many.storeCreditTransactions({
      from: r.storeCreditAccounts._id,
      to: r.storeCreditTransactions.accountId,
    }),
  },
  storeCreditTransactions: {
    account: r.one.storeCreditAccounts({
      from: r.storeCreditTransactions.accountId,
      to: r.storeCreditAccounts._id,
      optional: false,
    }),
    customer: r.one.customers({ from: r.storeCreditTransactions.customerId, to: r.customers._id, optional: false }),
    sale: r.one.sales({ from: r.storeCreditTransactions.saleId, to: r.sales._id }),
    saleReturn: r.one.saleReturns({ from: r.storeCreditTransactions.returnId, to: r.saleReturns._id }),
  },
}));
