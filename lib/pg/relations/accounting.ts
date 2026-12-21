import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the accounting domain's tables, read by `db.query`. See
 * ./index.ts for the rules every part follows.
 *
 * Those into another domain's tables (a line's branch, a journal's poster)
 * sit beside their foreign keys: a branch is `location` (or `paidLocation`,
 * `accountLocation`, …, after its column), a user `createdByUser`,
 * `reversedByUser`, ….
 */
export const accountingRelations = defineRelationsPart(schema, (r) => ({
  ledgerAccounts: {
    parent: r.one.ledgerAccounts({ from: r.ledgerAccounts.parentId, to: r.ledgerAccounts._id, alias: "ledger_account_parent" }),
    children: r.many.ledgerAccounts({ from: r.ledgerAccounts._id, to: r.ledgerAccounts.parentId, alias: "ledger_account_parent" }),
    journalLines: r.many.journalLines({ from: r.ledgerAccounts._id, to: r.journalLines.accountId }),
  },
  journals: {
    lines: r.many.journalLines({ from: r.journals._id, to: r.journalLines.journalId }),
    attachments: r.many.journalAttachments({ from: r.journals._id, to: r.journalAttachments.journalId }),
    /** The journal this one reverses. */
    reversalOfJournal: r.one.journals({ from: r.journals.reversalOf, to: r.journals._id, alias: "journal_reversal" }),
    /** The journal that reverses this one (at most one). */
    reversedByJournal: r.one.journals({ from: r.journals._id, to: r.journals.reversalOf, alias: "journal_reversal" }),
    location: r.one.locations({ from: r.journals.locationId, to: r.locations._id }),
    postedByUser: r.one.users({ from: r.journals.postedByUserId, to: r.users.id }),
  },
  journalLines: {
    journal: r.one.journals({ from: r.journalLines.journalId, to: r.journals._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.journalLines.accountId, to: r.ledgerAccounts._id, optional: false }),
    location: r.one.locations({ from: r.journalLines.locationId, to: r.locations._id }),
  },
  journalAttachments: {
    journal: r.one.journals({ from: r.journalAttachments.journalId, to: r.journals._id, optional: false }),
    uploadedByUser: r.one.users({ from: r.journalAttachments.uploadedByUserId, to: r.users.id }),
  },
  fiscalPeriods: {
    closedByUser: r.one.users({ from: r.fiscalPeriods.closedByUserId, to: r.users.id }),
    reopenedByUser: r.one.users({ from: r.fiscalPeriods.reopenedByUserId, to: r.users.id }),
  },
  openingBalances: {
    account: r.one.ledgerAccounts({ from: r.openingBalances.accountId, to: r.ledgerAccounts._id, optional: false }),
    location: r.one.locations({ from: r.openingBalances.locationId, to: r.locations._id }),
    accountLocation: r.one.locations({ from: r.openingBalances.accountLocationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.openingBalances.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.openingBalances.createdByUserId, to: r.users.id }),
  },
  openingDues: {
    location: r.one.locations({ from: r.openingDues.locationId, to: r.locations._id, optional: false }),
    reversedByUser: r.one.users({ from: r.openingDues.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.openingDues.createdByUserId, to: r.users.id }),
  },
  expenses: {
    categoryAccount: r.one.ledgerAccounts({ from: r.expenses.categoryAccountId, to: r.ledgerAccounts._id, optional: false }),
    paidAccount: r.one.ledgerAccounts({ from: r.expenses.paidAccountId, to: r.ledgerAccounts._id }),
    settlementAccount: r.one.ledgerAccounts({ from: r.expenses.settlementAccountId, to: r.ledgerAccounts._id }),
    recurringSuggestedAccount: r.one.ledgerAccounts({ from: r.expenses.recurringSuggestedAccountId, to: r.ledgerAccounts._id }),
    /** On a copy: the template that made it. */
    recurringTemplate: r.one.expenses({ from: r.expenses.recurringTemplateId, to: r.expenses._id, alias: "expense_recurring_template" }),
    /** On a template: the copies it made. */
    recurringCopies: r.many.expenses({ from: r.expenses._id, to: r.expenses.recurringTemplateId, alias: "expense_recurring_template" }),
    location: r.one.locations({ from: r.expenses.locationId, to: r.locations._id }),
    paidLocation: r.one.locations({ from: r.expenses.paidLocationId, to: r.locations._id }),
    settlementLocation: r.one.locations({ from: r.expenses.settlementLocationId, to: r.locations._id }),
    settledByUser: r.one.users({ from: r.expenses.settledByUserId, to: r.users.id }),
    voidedByUser: r.one.users({ from: r.expenses.voidedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.expenses.createdByUserId, to: r.users.id }),
    updatedByUser: r.one.users({ from: r.expenses.updatedByUserId, to: r.users.id }),
  },
  fundTransfers: {
    fromAccount: r.one.ledgerAccounts({ from: r.fundTransfers.fromAccountId, to: r.ledgerAccounts._id, optional: false }),
    toAccount: r.one.ledgerAccounts({ from: r.fundTransfers.toAccountId, to: r.ledgerAccounts._id, optional: false }),
    location: r.one.locations({ from: r.fundTransfers.locationId, to: r.locations._id }),
    fromLocation: r.one.locations({ from: r.fundTransfers.fromLocationId, to: r.locations._id }),
    toLocation: r.one.locations({ from: r.fundTransfers.toLocationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.fundTransfers.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.fundTransfers.createdByUserId, to: r.users.id }),
  },
  loans: {
    account: r.one.ledgerAccounts({ from: r.loans.accountId, to: r.ledgerAccounts._id, optional: false }),
    repayments: r.many.loanRepayments({ from: r.loans._id, to: r.loanRepayments.loanId }),
    accountLocation: r.one.locations({ from: r.loans.accountLocationId, to: r.locations._id }),
    location: r.one.locations({ from: r.loans.locationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.loans.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.loans.createdByUserId, to: r.users.id }),
  },
  loanRepayments: {
    loan: r.one.loans({ from: r.loanRepayments.loanId, to: r.loans._id, optional: false }),
    account: r.one.ledgerAccounts({ from: r.loanRepayments.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.loanRepayments.accountLocationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.loanRepayments.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.loanRepayments.createdByUserId, to: r.users.id }),
  },
  ownerMoney: {
    account: r.one.ledgerAccounts({ from: r.ownerMoney.accountId, to: r.ledgerAccounts._id, optional: false }),
    accountLocation: r.one.locations({ from: r.ownerMoney.accountLocationId, to: r.locations._id }),
    location: r.one.locations({ from: r.ownerMoney.locationId, to: r.locations._id }),
    reversedByUser: r.one.users({ from: r.ownerMoney.reversedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.ownerMoney.createdByUserId, to: r.users.id }),
  },
  fixedAssets: {
    assetAccount: r.one.ledgerAccounts({ from: r.fixedAssets.assetAccountId, to: r.ledgerAccounts._id, optional: false }),
    paidAccount: r.one.ledgerAccounts({ from: r.fixedAssets.paidAccountId, to: r.ledgerAccounts._id }),
    disposalAccount: r.one.ledgerAccounts({ from: r.fixedAssets.disposalAccountId, to: r.ledgerAccounts._id }),
    location: r.one.locations({ from: r.fixedAssets.locationId, to: r.locations._id }),
    paidLocation: r.one.locations({ from: r.fixedAssets.paidLocationId, to: r.locations._id }),
    disposalAccountLocation: r.one.locations({ from: r.fixedAssets.disposalAccountLocationId, to: r.locations._id }),
    disposalByUser: r.one.users({ from: r.fixedAssets.disposalByUserId, to: r.users.id }),
    voidedByUser: r.one.users({ from: r.fixedAssets.voidedByUserId, to: r.users.id }),
    createdByUser: r.one.users({ from: r.fixedAssets.createdByUserId, to: r.users.id }),
  },
  bankReconciliations: {
    account: r.one.ledgerAccounts({ from: r.bankReconciliations.accountId, to: r.ledgerAccounts._id, optional: false }),
    cleared: r.many.bankReconciliationLines({ from: r.bankReconciliations._id, to: r.bankReconciliationLines.reconciliationId }),
    createdByUser: r.one.users({ from: r.bankReconciliations.createdByUserId, to: r.users.id }),
    completedByUser: r.one.users({ from: r.bankReconciliations.completedByUserId, to: r.users.id }),
  },
  bankReconciliationLines: {
    reconciliation: r.one.bankReconciliations({
      from: r.bankReconciliationLines.reconciliationId,
      to: r.bankReconciliations._id,
      optional: false,
    }),
    journal: r.one.journals({ from: r.bankReconciliationLines.journalId, to: r.journals._id, optional: false }),
    line: r.one.journalLines({ from: r.bankReconciliationLines.lineId, to: r.journalLines._id, optional: false }),
  },
}));
