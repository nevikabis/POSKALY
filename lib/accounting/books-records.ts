import "server-only";

import { asc, inArray } from "drizzle-orm";
import {
  accountingRecoveries,
  bankReconciliationLines,
  bankReconciliations,
  expenses,
  fiscalPeriods,
  fixedAssets,
  fundTransfers,
  journalAttachments,
  ledgerAccounts,
  loanRepayments,
  loans,
  openingBalances,
  openingDues,
  ownerMoney,
  type ExpenseReceiptFile,
  type FiscalPeriodSnapshot,
  type PurchaseTaxSnapshot,
} from "@/lib/pg/schema";
import type { AccountSubtype, AccountType } from "@/lib/accounting/account-types";
import type { PostedStatus } from "@/lib/accounting/money-methods";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { RecurringInterval } from "@/lib/expenses/recurring-schedule";
import { actorRecord, present, type Executor } from "@/lib/accounting/books-db";

/**
 * The accounting tables' rows as the services read them: each in the shape a
 * lean MongoDB read gave its document (models/*.model.ts), ids as strings,
 * so the screens and the callers see what they saw before. A nested object
 * the schema flattened into columns (`settlement`, `recurring`, `disposal`,
 * `voided`, every `{ userId, name }`) is put back together; one that was
 * absent as a whole (its columns NULL) is null again. A field never set
 * (NULL here) is left out where the Mongo document left it out.
 */

/** `{ userId, name }`: who did something, a part never recorded left out. */
export interface ActorRecord {
  userId?: string;
  name?: string;
}

const actorOrNull = (userId: string | null, name: string | null): ActorRecord | null =>
  userId || name ? actorRecord(userId, name) : null;

// ---------------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------------

export interface AccountRecord {
  _id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  systemKey: SystemAccountKey | null;
  parentId: string | null;
  isSystem: boolean;
  isActive: boolean;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function accountRecordOf(row: typeof ledgerAccounts.$inferSelect): AccountRecord {
  return {
    _id: row._id,
    code: row.code,
    name: row.name,
    type: row.type,
    subtype: row.subtype,
    systemKey: row.systemKey ?? null,
    parentId: row.parentId ?? null,
    isSystem: row.isSystem,
    isActive: row.isActive,
    ...present("description", row.description),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Fiscal periods
// ---------------------------------------------------------------------------

export interface FiscalPeriodRecord {
  _id: string;
  label: string;
  from: Date;
  to: Date;
  timezone: string;
  status: "closed" | "reopened";
  closedAt: Date;
  closedBy: ActorRecord;
  reopenedAt: Date | null;
  reopenedBy: ActorRecord | null;
  snapshot: FiscalPeriodSnapshot;
  snapshotPending: boolean;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function fiscalPeriodRecordOf(row: typeof fiscalPeriods.$inferSelect): FiscalPeriodRecord {
  return {
    _id: row._id,
    label: row.label,
    from: row.from,
    to: row.to,
    timezone: row.timezone,
    status: row.status,
    closedAt: row.closedAt,
    closedBy: actorRecord(row.closedByUserId, row.closedByName),
    reopenedAt: row.reopenedAt ?? null,
    reopenedBy: actorOrNull(row.reopenedByUserId, row.reopenedByName),
    snapshot: row.snapshot,
    snapshotPending: row.snapshotPending,
    note: row.note ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Opening figures
// ---------------------------------------------------------------------------

export interface OpeningBalanceRecord {
  _id: string;
  number: string;
  day: string;
  date: Date;
  accountId: string;
  amount: number;
  currency: string;
  locationId: string | null;
  accountLocationId: string | null;
  note?: string;
  status: PostedStatus;
  liveAccountKey?: string;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  createdBy: ActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function openingBalanceRecordOf(row: typeof openingBalances.$inferSelect): OpeningBalanceRecord {
  return {
    _id: row._id,
    number: row.number,
    day: row.day,
    date: row.date,
    accountId: row.accountId,
    amount: Number(row.amount),
    currency: row.currency,
    locationId: row.locationId ?? null,
    accountLocationId: row.accountLocationId ?? null,
    ...present("note", row.note),
    status: row.status,
    ...present("liveAccountKey", row.liveAccountKey),
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface OpeningDueRecord {
  _id: string;
  number: string;
  partyType: "customer" | "supplier";
  partyId: string;
  partyName: string;
  locationId: string;
  day: string;
  date: Date;
  dueDay: string;
  amount: number;
  due: number;
  currency: string;
  reference?: string;
  note?: string;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  createdBy: ActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function openingDueRecordOf(row: typeof openingDues.$inferSelect): OpeningDueRecord {
  return {
    _id: row._id,
    number: row.number,
    partyType: row.partyType,
    partyId: row.partyId,
    partyName: row.partyName,
    locationId: row.locationId,
    day: row.day,
    date: row.date,
    dueDay: row.dueDay,
    amount: Number(row.amount),
    due: Number(row.due),
    currency: row.currency,
    ...present("reference", row.reference),
    ...present("note", row.note),
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

export interface ExpenseSettlementRecord {
  paidAt: Date;
  accountId: string;
  locationId: string | null;
  sequence: number;
  settledBy: ActorRecord | null;
}

export interface ExpenseRecurringRecord {
  enabled: boolean;
  interval: RecurringInterval;
  nextDueDay: string | null;
  endsDay: string | null;
  templateId: string | null;
  autoPay?: boolean;
  suggestedAccountId: string | null;
}

export interface ExpenseRecord {
  _id: string;
  number: string;
  day: string;
  date: Date;
  locationId: string | null;
  categoryAccountId: string;
  amount: number;
  /** G13: the input tax inside `amount`; 0: none. */
  taxAmount: number;
  /** G13: that tax rate by rate; null without tax. */
  tax: PurchaseTaxSnapshot | null;
  currency: string;
  description: string;
  payee: string | null;
  paidAccountId: string | null;
  paidLocationId: string | null;
  reference: string | null;
  receipt: ExpenseReceiptFile | null;
  settlement: ExpenseSettlementRecord | null;
  settlementSequence: number;
  recurring: ExpenseRecurringRecord | null;
  note: string | null;
  revision: number;
  version: number;
  status: "active" | "void";
  voidedAt: Date | null;
  voidedBy: ActorRecord | null;
  voidReason: string | null;
  createdBy: ActorRecord;
  updatedBy: ActorRecord | null;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function expenseRecordOf(row: typeof expenses.$inferSelect): ExpenseRecord {
  return {
    _id: row._id,
    number: row.number,
    day: row.day,
    date: row.date,
    locationId: row.locationId ?? null,
    categoryAccountId: row.categoryAccountId,
    amount: Number(row.amount),
    taxAmount: Number(row.taxAmount ?? 0),
    tax: row.tax ?? null,
    currency: row.currency,
    description: row.description,
    payee: row.payee ?? null,
    paidAccountId: row.paidAccountId ?? null,
    paidLocationId: row.paidLocationId ?? null,
    reference: row.reference ?? null,
    receipt: row.receipt ?? null,
    settlement:
      row.settlementPaidAt && row.settlementAccountId && row.settlementSeq !== null
        ? {
            paidAt: row.settlementPaidAt,
            accountId: row.settlementAccountId,
            locationId: row.settlementLocationId ?? null,
            sequence: row.settlementSeq,
            settledBy: actorOrNull(row.settledByUserId, row.settledByName),
          }
        : null,
    settlementSequence: row.settlementSequence,
    recurring:
      row.recurringEnabled !== null && row.recurringInterval
        ? {
            enabled: row.recurringEnabled,
            interval: row.recurringInterval,
            nextDueDay: row.recurringNextDueDay ?? null,
            endsDay: row.recurringEndsDay ?? null,
            templateId: row.recurringTemplateId ?? null,
            ...(row.recurringAutoPay !== null ? { autoPay: row.recurringAutoPay } : {}),
            suggestedAccountId: row.recurringSuggestedAccountId ?? null,
          }
        : null,
    note: row.note ?? null,
    revision: row.revision,
    version: row.version,
    status: row.status,
    voidedAt: row.voidedAt ?? null,
    voidedBy: actorOrNull(row.voidedByUserId, row.voidedByName),
    voidReason: row.voidReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    updatedBy: actorOrNull(row.updatedByUserId, row.updatedByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A schedule (`recurring`) as its columns; null clears them all. */
export function recurringColumns(recurring: Omit<ExpenseRecurringRecord, "suggestedAccountId"> & { suggestedAccountId?: string | null } | null) {
  return {
    recurringEnabled: recurring ? recurring.enabled : null,
    recurringInterval: recurring ? recurring.interval : null,
    recurringNextDueDay: recurring?.nextDueDay ?? null,
    recurringEndsDay: recurring?.endsDay ?? null,
    recurringTemplateId: recurring?.templateId ?? null,
    recurringAutoPay: recurring && recurring.autoPay !== undefined ? recurring.autoPay : null,
    recurringSuggestedAccountId: recurring?.suggestedAccountId ?? null,
  };
}

/** A later payment (`settlement`) as its columns; null clears them all. */
export function settlementColumns(settlement: ExpenseSettlementRecord | null) {
  return {
    settlementPaidAt: settlement?.paidAt ?? null,
    settlementAccountId: settlement?.accountId ?? null,
    settlementLocationId: settlement?.locationId ?? null,
    settlementSeq: settlement?.sequence ?? null,
    settledByUserId: settlement?.settledBy?.userId ?? null,
    settledByName: settlement?.settledBy?.name ?? null,
  };
}

// ---------------------------------------------------------------------------
// Fund transfers, loans, the owner's money
// ---------------------------------------------------------------------------

export interface FundTransferRecord {
  _id: string;
  number: string;
  transferredAt: Date;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  currency: string;
  locationId: string | null;
  fromLocationId: string | null;
  toLocationId: string | null;
  reference?: string;
  note?: string;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  createdBy: ActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function fundTransferRecordOf(row: typeof fundTransfers.$inferSelect): FundTransferRecord {
  return {
    _id: row._id,
    number: row.number,
    transferredAt: row.transferredAt,
    fromAccountId: row.fromAccountId,
    toAccountId: row.toAccountId,
    amount: Number(row.amount),
    currency: row.currency,
    locationId: row.locationId ?? null,
    fromLocationId: row.fromLocationId ?? null,
    toLocationId: row.toLocationId ?? null,
    ...present("reference", row.reference),
    ...present("note", row.note),
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface LoanRepaymentRecord {
  _id: string;
  seq: number;
  day: string;
  paidAt: Date;
  principal: number;
  interest: number;
  accountId: string;
  accountLocationId: string | null;
  reference: string | null;
  note: string | null;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  createdBy: ActorRecord;
  requestKey: string | null;
}

export interface LoanRecord {
  _id: string;
  number: string;
  lenderName: string;
  day: string;
  receivedAt: Date;
  amount: number;
  currency: string;
  accountId: string;
  accountLocationId: string | null;
  locationId: string | null;
  interestRate: number | null;
  reference: string | null;
  note: string | null;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  repaidPrincipal: number;
  interestPaid: number;
  repaymentSeq: number;
  repayments: LoanRepaymentRecord[];
  createdBy: ActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function loanRepaymentRecordOf(row: typeof loanRepayments.$inferSelect): LoanRepaymentRecord {
  return {
    _id: row._id,
    seq: row.seq,
    day: row.day,
    paidAt: row.paidAt,
    principal: Number(row.principal),
    interest: Number(row.interest),
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    requestKey: row.requestKey ?? null,
  };
}

export function loanRecordOf(row: typeof loans.$inferSelect, repayments: LoanRepaymentRecord[]): LoanRecord {
  return {
    _id: row._id,
    number: row.number,
    lenderName: row.lenderName,
    day: row.day,
    receivedAt: row.receivedAt,
    amount: Number(row.amount),
    currency: row.currency,
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    locationId: row.locationId ?? null,
    interestRate: row.interestRate === null ? null : Number(row.interestRate),
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    repaidPrincipal: Number(row.repaidPrincipal),
    interestPaid: Number(row.interestPaid),
    repaymentSeq: row.repaymentSeq,
    repayments,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Loans with their repayments in order (`seq`). */
export async function loanRecordsOf(executor: Executor, rows: Array<typeof loans.$inferSelect>): Promise<LoanRecord[]> {
  if (rows.length === 0) return [];
  const repayments = await executor
    .select()
    .from(loanRepayments)
    .where(inArray(loanRepayments.loanId, rows.map((row) => row._id)))
    .orderBy(asc(loanRepayments.loanId), asc(loanRepayments.seq));
  const byLoan = new Map<string, LoanRepaymentRecord[]>();
  for (const repayment of repayments) {
    byLoan.set(repayment.loanId, [...(byLoan.get(repayment.loanId) ?? []), loanRepaymentRecordOf(repayment)]);
  }
  return rows.map((row) => loanRecordOf(row, byLoan.get(row._id) ?? []));
}

export interface OwnerMoneyRecord {
  _id: string;
  number: string;
  kind: "capital" | "drawing";
  day: string;
  movedAt: Date;
  amount: number;
  currency: string;
  accountId: string;
  accountLocationId: string | null;
  locationId: string | null;
  ownerName: string | null;
  reference: string | null;
  note: string | null;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedBy: ActorRecord | null;
  reversalReason: string | null;
  createdBy: ActorRecord;
  requestKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export function ownerMoneyRecordOf(row: typeof ownerMoney.$inferSelect): OwnerMoneyRecord {
  return {
    _id: row._id,
    number: row.number,
    kind: row.kind,
    day: row.day,
    movedAt: row.movedAt,
    amount: Number(row.amount),
    currency: row.currency,
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    locationId: row.locationId ?? null,
    ownerName: row.ownerName ?? null,
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedBy: actorOrNull(row.reversedByUserId, row.reversedByName),
    reversalReason: row.reversalReason ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    ...present("requestKey", row.requestKey),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Fixed assets
// ---------------------------------------------------------------------------

export interface FixedAssetRecord {
  _id: string;
  number: string;
  name: string;
  description: string | null;
  locationId: string | null;
  assetAccountId: string;
  acquiredDay: string;
  acquiredAt: Date;
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  depreciationStart: string;
  method: "straight_line";
  funding: "paid" | "existing";
  paidAccountId: string | null;
  paidLocationId: string | null;
  currency: string;
  status: "active" | "disposed" | "voided";
  disposal: {
    day: string;
    at: Date;
    proceeds: number;
    accountId: string | null;
    accountLocationId: string | null;
    note: string | null;
    by: ActorRecord | null;
  } | null;
  voided: { at: Date; reason: string; by: ActorRecord | null } | null;
  createdBy: ActorRecord;
  requestKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function fixedAssetRecordOf(row: typeof fixedAssets.$inferSelect): FixedAssetRecord {
  return {
    _id: row._id,
    number: row.number,
    name: row.name,
    description: row.description ?? null,
    locationId: row.locationId ?? null,
    assetAccountId: row.assetAccountId,
    acquiredDay: row.acquiredDay,
    acquiredAt: row.acquiredAt,
    cost: Number(row.cost),
    salvageValue: Number(row.salvageValue),
    usefulLifeMonths: row.usefulLifeMonths,
    depreciationStart: row.depreciationStart,
    method: row.method,
    funding: row.funding,
    paidAccountId: row.paidAccountId ?? null,
    paidLocationId: row.paidLocationId ?? null,
    currency: row.currency,
    status: row.status,
    disposal:
      row.disposalDay && row.disposalAt && row.disposalProceeds !== null
        ? {
            day: row.disposalDay,
            at: row.disposalAt,
            proceeds: Number(row.disposalProceeds),
            accountId: row.disposalAccountId ?? null,
            accountLocationId: row.disposalAccountLocationId ?? null,
            note: row.disposalNote ?? null,
            by: actorOrNull(row.disposalByUserId, row.disposalByName),
          }
        : null,
    voided:
      row.voidedAt && row.voidedReason !== null
        ? { at: row.voidedAt, reason: row.voidedReason, by: actorOrNull(row.voidedByUserId, row.voidedByName) }
        : null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    requestKey: row.requestKey ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Bank reconciliation
// ---------------------------------------------------------------------------

export interface ClearedLineRecord {
  journalId: string;
  lineId: string;
  day: string;
  amount: number;
}

export interface BankReconciliationRecord {
  _id: string;
  accountId: string;
  statementDay: string;
  statementBalance: number;
  openingBalance: number;
  previousDay: string | null;
  currency: string;
  status: "draft" | "completed";
  cleared: ClearedLineRecord[];
  note: string | null;
  createdBy: ActorRecord;
  completedAt: Date | null;
  completedBy: ActorRecord | null;
  createdAt: Date;
  updatedAt: Date;
}

export function bankReconciliationRecordOf(row: typeof bankReconciliations.$inferSelect, cleared: ClearedLineRecord[]): BankReconciliationRecord {
  return {
    _id: row._id,
    accountId: row.accountId,
    statementDay: row.statementDay,
    statementBalance: Number(row.statementBalance),
    openingBalance: Number(row.openingBalance),
    previousDay: row.previousDay ?? null,
    currency: row.currency,
    status: row.status,
    cleared,
    note: row.note ?? null,
    createdBy: actorRecord(row.createdByUserId, row.createdByName),
    completedAt: row.completedAt ?? null,
    completedBy: actorOrNull(row.completedByUserId, row.completedByName),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Reconciliations with the lines each cleared (in no particular order: a set). */
export async function bankReconciliationRecordsOf(
  executor: Executor,
  rows: Array<typeof bankReconciliations.$inferSelect>,
): Promise<BankReconciliationRecord[]> {
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(bankReconciliationLines)
    .where(inArray(bankReconciliationLines.reconciliationId, rows.map((row) => row._id)));
  const byReconciliation = new Map<string, ClearedLineRecord[]>();
  for (const line of lines) {
    byReconciliation.set(line.reconciliationId, [
      ...(byReconciliation.get(line.reconciliationId) ?? []),
      { journalId: line.journalId, lineId: line.lineId, day: line.day, amount: Number(line.amount) },
    ]);
  }
  return rows.map((row) => bankReconciliationRecordOf(row, byReconciliation.get(row._id) ?? []));
}

// ---------------------------------------------------------------------------
// Recovery rows and journal attachments
// ---------------------------------------------------------------------------

export interface AccountingRecoveryRecord {
  _id: string;
  key: string;
  event: string;
  sourceId: string;
  attempts: number;
  error: string;
  lastAttemptAt: Date;
  nextAttemptAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export function accountingRecoveryRecordOf(row: typeof accountingRecoveries.$inferSelect): AccountingRecoveryRecord {
  return {
    _id: row._id,
    key: row.key,
    event: row.event,
    sourceId: row.sourceId,
    attempts: row.attempts,
    error: row.error,
    lastAttemptAt: row.lastAttemptAt,
    nextAttemptAt: row.nextAttemptAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface JournalAttachmentRecord {
  _id: string;
  journalId: string;
  key: string;
  name: string;
  contentType: string;
  size: number;
  uploadedBy: ActorRecord;
  createdAt: Date;
}

export function journalAttachmentRecordOf(row: typeof journalAttachments.$inferSelect): JournalAttachmentRecord {
  return {
    _id: row._id,
    journalId: row.journalId,
    key: row.key,
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    uploadedBy: actorRecord(row.uploadedByUserId, row.uploadedByName),
    createdAt: row.createdAt,
  };
}
