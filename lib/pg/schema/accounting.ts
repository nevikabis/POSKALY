import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, type AccountSubtype, type AccountType } from "../../accounting/account-types";
import { JOURNAL_PARTY_TYPES, JOURNAL_SOURCE_KINDS, type JournalPartyType, type JournalSourceKind } from "../../accounting/journal-sources";
import { POSTED_STATUSES, type PostedStatus } from "../../accounting/money-methods";
import { SYSTEM_ACCOUNT_KEYS, type SystemAccountKey } from "../../accounting/system-accounts";
import { RECURRING_INTERVALS, type RecurringInterval } from "../../expenses/recurring-schedule";
import { at, idPk, idRef, money, rate, table, timestamps } from "../columns";
import { locations } from "./catalog";
import { users } from "./identity";
import type { PurchaseTaxSnapshot } from "./stock";

/**
 * The accounting domain's tables: the chart of accounts, the journals, and
 * the money documents that post to them.
 *
 * Mongo model → table:
 * - Account (models/account.model.ts) → `ledger_accounts`, not `accounts`:
 *   Better Auth's login table is `account` (docs/POSTGRESQL_MIGRATION.md §4.3).
 * - Journal (journal.model.ts) → `journals`; its `lines` array → child table
 *   `journal_lines` (every report groups lines).
 * - JournalAttachment (journal-attachment.model.ts) → `journal_attachments`.
 * - FiscalPeriod (fiscal-period.model.ts) → `fiscal_periods`; its `snapshot`
 *   (with the `snapshot.accounts` array) → JSONB: written once at the close,
 *   only ever shown with its period.
 * - OpeningBalance (opening-balance.model.ts) → `opening_balances`.
 * - OpeningDue (opening-due.model.ts) → `opening_dues`.
 * - Expense (expense.model.ts) → `expenses`; `receipt` (the file) → JSONB;
 *   `settlement` and `recurring` → columns, because the payables, AP aging and
 *   the recurring sweep filter on them.
 * - FundTransfer (fund-transfer.model.ts) → `fund_transfers`.
 * - Loan (loan.model.ts) → `loans`; its `repayments` array → child table
 *   `loan_repayments` (reconcile and reversal find one by its id).
 * - OwnerMoney (owner-money.model.ts) → `owner_money`.
 * - FixedAsset (fixed-asset.model.ts) → `fixed_assets`; `disposal` and
 *   `voided` → columns.
 * - BankReconciliation (bank-reconciliation.model.ts) →
 *   `bank_reconciliations`; its `cleared` array → child table
 *   `bank_reconciliation_lines` ("is this line already cleared?").
 * - AccountingRecovery (accounting-recovery.model.ts) → `accounting_recoveries`.
 *
 * A nested object became columns named by its path: `source.kind` →
 * `sourceKind`, `recurring.nextDueDay` → `recurringNextDueDay`,
 * `disposal.proceeds` → `disposalProceeds`, `voided.reason` → `voidedReason`.
 * Every "who did it" (`createdBy`, `reversedBy`, `postedBy`, …: `{ userId,
 * name }`) is two columns, `createdByUserId` and `createdByName`. Two names do
 * not follow the path, because the path's name is taken:
 * - `expenses.settlement.sequence` → `settlementSeq` (the expense's own
 *   `settlementSequence`, the count of payments, keeps its name);
 * - `expenses.settlement.settledBy` → `settledByUserId`, `settledByName`.
 * A nested object that could be absent as a whole (`settlement`, `recurring`,
 * `disposal`, `voided`) is absent when its required columns are NULL; a CHECK
 * keeps those columns NULL together.
 *
 * Kept as in Mongo: every unique, partial and sparse index (a Mongo
 * `partialFilterExpression: { x: { $type: … } }` is `WHERE x IS NOT NULL`),
 * every `enum` and `min`/`max` as a CHECK, every `match` on a month as a CHECK,
 * every `maxlength` as a `varchar` length. The enum CHECKs are built from the
 * lists in lib/accounting, so a new system account key or journal source kind
 * reaches the database through the next generated migration.
 *
 * Left to the services, as Mongoose did them in code rather than in the
 * data: `trim`, `uppercase` (currency), the journal's 2–500 lines and
 * debits = credits (the `validate` hook), the 5000 lines a reconciliation
 * ticks, and the accounts' `immutable` `systemKey` and `isSystem`.
 *
 * Not in Mongo, and why:
 * - `journal_lines.position` keeps the order the lines were written in (an
 *   array kept it by itself), and `journal_lines.day` copies the journal's
 *   day so the per-account, per-branch and per-party indexes can include it.
 * - `loan_repayments` is unique on (loan, seq): `seq` comes from the loan's
 *   own counter, so it never repeats, and the pair is the repayments' order.
 * - A "YYYY-MM-DD" business day is a `date`, read back as the same string.
 * - A newest-first index column is `.desc().nullsFirst()`. That is what a
 *   plain `ORDER BY x DESC` (Drizzle's `desc()`) reads; Drizzle's bare
 *   `.desc()` in an index writes `DESC NULLS LAST`, and such a query cannot
 *   use it and sorts instead.
 *
 * Foreign keys are declared here, those into another domain too (T3.7: a
 * branch, `locations`, and a staff account, `users`; named
 * `<table>_<column>_fkey`, NO ACTION). Neither blocks a delete the Mongo
 * services allow: lib/locations/references.ts and lib/access/staff-records.ts
 * refuse to delete a branch or an account that any Mongo path with that
 * `ref` names, and every such column here had one. (Loan, OwnerMoney,
 * FixedAsset, BankReconciliation and JournalAttachment are missing from the
 * models barrel, so in Mongo those two checks see them only once their module
 * has loaded; here the key always holds.) Party ids (`partyId` with
 * `partyType` customer or supplier) name one of two tables, so they get no
 * foreign key.
 *
 * Journals and their lines are append-only: a trigger refuses every UPDATE
 * and DELETE (lib/pg/migrations, the append-only migration), as
 * models/journal.model.ts refused them. A line lets one UPDATE through: a
 * customer merge's, which changes `party_id` and nothing else
 * (lib/customers/customer-merge.ts moves the dropped customer's lines).
 */

// ---------------------------------------------------------------------------
// Value lists the models kept beside their schema (models/*.model.ts imports
// mongoose, so a schema file cannot import them from there).
// ---------------------------------------------------------------------------

const FISCAL_PERIOD_STATUSES = ["closed", "reopened"] as const;
type FiscalPeriodStatus = (typeof FISCAL_PERIOD_STATUSES)[number];

const OPENING_DUE_PARTIES = ["customer", "supplier"] as const;
type OpeningDueParty = (typeof OPENING_DUE_PARTIES)[number];

const EXPENSE_STATUSES = ["active", "void"] as const;
type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

const OWNER_MONEY_KINDS = ["capital", "drawing"] as const;
type OwnerMoneyKind = (typeof OWNER_MONEY_KINDS)[number];

const FIXED_ASSET_STATUSES = ["active", "disposed", "voided"] as const;
type FixedAssetStatus = (typeof FIXED_ASSET_STATUSES)[number];
const FIXED_ASSET_METHODS = ["straight_line"] as const;
const FIXED_ASSET_FUNDING = ["paid", "existing"] as const;

const BANK_RECONCILIATION_STATUSES = ["draft", "completed"] as const;
type BankReconciliationStatus = (typeof BANK_RECONCILIATION_STATUSES)[number];

/** What a fiscal period's close recorded: the month's activity and the trial balance at its end. */
export interface FiscalPeriodSnapshot {
  currency: string;
  income: number;
  expenses: number;
  net: number;
  journals: number;
  totalDebit: number;
  totalCredit: number;
  accounts: Array<{
    accountId: string;
    code: string;
    name: string;
    type: string;
    debit: number;
    credit: number;
    balance: number;
  }>;
}

/** An expense's receipt file in private storage (`private/expense-receipts/…`). */
export interface ExpenseReceiptFile {
  key: string;
  name: string;
  contentType: string;
  size: number;
}

// ---------------------------------------------------------------------------
// CHECK helpers
// ---------------------------------------------------------------------------

/** `column IN ('a', 'b', …)`, from a list in code, so the CHECK follows the list. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value.replaceAll("'", "''")}'`).join(", "))})`;
}

/** NULL, or one of the list. */
function nullOrOneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} is null or ${oneOf(column, values)}`;
}

/** The columns are all NULL or all set: a nested object that is there or not. */
function allOrNone(...columns: [AnyPgColumn, AnyPgColumn, ...AnyPgColumn[]]): SQL {
  const [first, ...rest] = columns;
  return sql.join(
    rest.map((column) => sql`(${first} is null) = (${column} is null)`),
    sql` and `,
  );
}

/** A business month, "YYYY-MM". */
function isMonth(column: AnyPgColumn): SQL {
  return sql`${column} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`;
}

/** The subtype belongs to the type (Account's `validate` hook). */
function subtypeOfType(type: AnyPgColumn, subtype: AnyPgColumn): SQL {
  return sql.join(
    ACCOUNT_TYPES.map((value) => sql`(${type} = ${sql.raw(`'${value}'`)} and ${oneOf(subtype, ACCOUNT_SUBTYPES[value])})`),
    sql` or `,
  );
}

// ---------------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------------

/**
 * One account of the chart (D-E10): a system account (one row per key in
 * lib/accounting/system-accounts.ts) or one of the business's own. Never
 * deleted, since journals name them; a custom one no longer wanted is
 * deactivated.
 */
export const ledgerAccounts = table(
  "ledger_accounts",
  {
    _id: idPk(),
    code: varchar({ length: 20 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    type: text().$type<AccountType>().notNull(),
    subtype: text().$type<AccountSubtype>().notNull(),
    /** Set on a system account: the key the posting rules name. Never changes. */
    systemKey: text().$type<SystemAccountKey>(),
    /** A custom account may sit under another of the same type. */
    parentId: idRef().references((): AnyPgColumn => ledgerAccounts._id),
    /** Never changes. */
    isSystem: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    description: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("ledger_accounts_code_key").on(t.code),
    uniqueIndex("ledger_accounts_system_key_key").on(t.systemKey).where(sql`${t.systemKey} is not null`),
    index("ledger_accounts_type_code_idx").on(t.type, t.code),
    index("ledger_accounts_parent_id_idx").on(t.parentId).where(sql`${t.parentId} is not null`),
    check("ledger_accounts_type_check", oneOf(t.type, ACCOUNT_TYPES)),
    check("ledger_accounts_subtype_check", subtypeOfType(t.type, t.subtype)),
    check("ledger_accounts_system_key_check", nullOrOneOf(t.systemKey, SYSTEM_ACCOUNT_KEYS)),
  ],
);

// ---------------------------------------------------------------------------
// Journals
// ---------------------------------------------------------------------------

/**
 * A journal: one money event, as lines that balance (D-E11). Append-only:
 * a mistake is fixed by its reversal (`reversalOf`); a trigger refuses
 * UPDATE and DELETE (see the file comment). `key` comes from the source event and is
 * unique, so a retried post collides instead of counting money twice.
 */
export const journals = table(
  "journals",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    /** The instant the event happened (after a period-close redirect, the first instant of the open period). */
    date: at().notNull(),
    /** `date`'s calendar day in the business timezone: what every period, "as of" and report reads. */
    day: date().notNull(),
    /** "2026-10": the business month of `day`. */
    period: varchar({ length: 7 }).notNull(),
    originalDate: at(),
    originalDay: date(),
    /** The closed period the journal belonged to, when it was moved out of it. */
    redirectedFrom: text(),
    currency: varchar({ length: 3 }).notNull(),
    /** Σ debit = Σ credit of the event's lines (the inter-branch lines the writer adds are not in it). */
    amount: money().notNull(),
    sourceKind: text().$type<JournalSourceKind>().notNull(),
    /** The document behind it; its table depends on `sourceKind`, so no foreign key. */
    sourceId: idRef(),
    /** The document's number, for people. */
    sourceRef: varchar({ length: 60 }),
    key: varchar({ length: 300 }).notNull(),
    reversalOf: idRef().references((): AnyPgColumn => journals._id),
    memo: varchar({ length: 500 }),
    /** The document's branch, when the whole event happened at one. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "journals_location_id_fkey" }),
    postedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "journals_posted_by_user_id_fkey" }),
    postedByName: varchar({ length: 200 }),
    /** No `updatedAt`: nothing updates a journal. */
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    // THE idempotency line.
    uniqueIndex("journals_key_key").on(t.key),
    uniqueIndex("journals_number_key").on(t.number),
    // One reversal per journal.
    uniqueIndex("journals_reversal_of_key").on(t.reversalOf).where(sql`${t.reversalOf} is not null`),
    // What journal_lines' (journal_id, day) foreign key points at.
    unique("journals_id_day_key").on(t._id, t.day),
    // The journal list, newest first.
    index("journals_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // Tracing a document's journals; the reconcile's "what has this posted".
    index("journals_source_idx").on(t.sourceKind, t.sourceId),
    check("journals_period_check", sql`${t.period} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check("journals_amount_check", sql`${t.amount} >= 0`),
    check("journals_source_kind_check", oneOf(t.sourceKind, JOURNAL_SOURCE_KINDS)),
  ],
);

/**
 * One line of a journal (`Journal.lines`): a debit OR a credit on one
 * account, with the branch and the party it concerns.
 *
 * `day` is the journal's, copied so that an account's ledger, a branch's
 * figures and a party's statement each read one index, as the Mongo indexes
 * on `lines.accountId`/`lines.locationId`/`lines.partyId` + `day` did. The
 * foreign key is on (journal, day) together, so a copy that differs from its
 * journal's day is refused. `position` keeps the lines in the order written.
 */
export const journalLines = table(
  "journal_lines",
  {
    _id: idPk(),
    journalId: idRef().notNull(),
    day: date().notNull(),
    position: integer().notNull(),
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** The account's code when posted (renumbering does not rewrite history). */
    accountCode: varchar({ length: 20 }).notNull(),
    /** The system key the rule named, when it named one. */
    systemKey: text().$type<SystemAccountKey>(),
    debit: money().notNull().default(0),
    credit: money().notNull().default(0),
    memo: varchar({ length: 500 }),
    partyType: text().$type<JournalPartyType>(),
    /** A customer's or a supplier's id, by `partyType`. */
    partyId: idRef(),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "journal_lines_location_id_fkey" }),
  },
  (t) => [
    foreignKey({
      name: "journal_lines_journal_id_day_fkey",
      columns: [t.journalId, t.day],
      foreignColumns: [journals._id, journals.day],
    }).onDelete("cascade"),
    uniqueIndex("journal_lines_journal_position_key").on(t.journalId, t.position),
    // The general ledger of one account, and balances as of a day.
    index("journal_lines_account_day_idx").on(t.accountId, t.day),
    // A branch's figures.
    index("journal_lines_location_day_idx").on(t.locationId, t.day),
    // A party's statement (G2).
    index("journal_lines_party_day_idx").on(t.partyId, t.day).where(sql`${t.partyId} is not null`),
    check("journal_lines_debit_check", sql`${t.debit} >= 0`),
    check("journal_lines_credit_check", sql`${t.credit} >= 0`),
    // Every line is a debit or a credit, not both and not neither.
    check("journal_lines_one_side_check", sql`(${t.debit} > 0) <> (${t.credit} > 0)`),
    check("journal_lines_system_key_check", nullOrOneOf(t.systemKey, SYSTEM_ACCOUNT_KEYS)),
    check("journal_lines_party_type_check", nullOrOneOf(t.partyType, JOURNAL_PARTY_TYPES)),
  ],
);

/**
 * A file kept with a journal (the bank slip, invoice or photo behind it),
 * beside the append-only journal rather than on it. The file is in private
 * storage; removing one deletes the file and this row.
 */
export const journalAttachments = table(
  "journal_attachments",
  {
    _id: idPk(),
    journalId: idRef()
      .notNull()
      .references(() => journals._id),
    /** Private storage key. */
    key: varchar({ length: 512 }).notNull(),
    name: varchar({ length: 200 }).notNull(),
    contentType: varchar({ length: 100 }).notNull(),
    size: integer().notNull(),
    uploadedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "journal_attachments_uploaded_by_user_id_fkey" }),
    uploadedByName: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("journal_attachments_journal_created_idx").on(t.journalId, t.createdAt),
    uniqueIndex("journal_attachments_key_key").on(t.key),
    check("journal_attachments_size_check", sql`${t.size} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Fiscal periods
// ---------------------------------------------------------------------------

/**
 * A closed fiscal period: the line under a business month. It changes only
 * where new journals are dated, never the journals. Only the latest close can
 * be reopened; a reopened row stays for the record.
 */
export const fiscalPeriods = table(
  "fiscal_periods",
  {
    _id: idPk(),
    /** "2026-09": the business month closed. */
    label: varchar({ length: 7 }).notNull(),
    /** First instant this close covers. */
    from: at().notNull(),
    /** Last instant of the month, inclusive. */
    to: at().notNull(),
    /** The business timezone the month was read in. */
    timezone: text().notNull(),
    status: text().$type<FiscalPeriodStatus>().notNull().default("closed"),
    closedAt: at().notNull(),
    closedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fiscal_periods_closed_by_user_id_fkey" }),
    closedByName: varchar({ length: 200 }),
    reopenedAt: at(),
    reopenedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fiscal_periods_reopened_by_user_id_fkey" }),
    reopenedByName: varchar({ length: 200 }),
    snapshot: jsonb().$type<FiscalPeriodSnapshot>().notNull(),
    /** The line is drawn and the snapshot not yet recorded (or never, when the close died). */
    snapshotPending: boolean().notNull().default(false),
    note: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    // One live close per month; reopened rows stay beside it.
    uniqueIndex("fiscal_periods_label_closed_key").on(t.label).where(sql`${t.status} = 'closed'`),
    // "Closed through": the latest live close.
    index("fiscal_periods_status_to_idx").on(t.status, t.to.desc().nullsFirst()),
    check("fiscal_periods_label_check", isMonth(t.label)),
    check("fiscal_periods_status_check", oneOf(t.status, FISCAL_PERIOD_STATUSES)),
  ],
);

// ---------------------------------------------------------------------------
// Opening figures
// ---------------------------------------------------------------------------

/**
 * An account's balance on the day the business started keeping its books
 * here, against `opening_balance_equity`. Never edited: reversed and entered
 * again.
 */
export const openingBalances = table(
  "opening_balances",
  {
    _id: idPk(),
    number: text().notNull(),
    day: date().notNull(),
    /** The start of `day` in the business timezone: the journal's date. */
    date: at().notNull(),
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** On the account's normal side; below zero for the other side (an overdrawn bank). */
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "opening_balances_location_id_fkey" }),
    /** The branch whose cash the account is; none = `locationId`. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "opening_balances_account_location_id_fkey" }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    /** The money account's id while this is its live opening; cleared when reversed. */
    liveAccountKey: varchar({ length: 40 }),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "opening_balances_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "opening_balances_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("opening_balances_number_key").on(t.number),
    index("opening_balances_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("opening_balances_account_day_idx").on(t.accountId, t.day.desc().nullsFirst()),
    uniqueIndex("opening_balances_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    // One live opening per cash or bank account (Money review gap 5).
    uniqueIndex("opening_balances_live_account_key_key").on(t.liveAccountKey).where(sql`${t.liveAccountKey} is not null`),
    check("opening_balances_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

/**
 * What a customer owed, or the business owed a supplier, on the day it
 * started keeping its books here. Paid like a sale's due or a bill: a receipt
 * or payment allocates to it and takes it off `due`.
 */
export const openingDues = table(
  "opening_dues",
  {
    _id: idPk(),
    number: text().notNull(),
    partyType: text().$type<OpeningDueParty>().notNull(),
    /** A customer's or a supplier's id, by `partyType`. */
    partyId: idRef().notNull(),
    partyName: varchar({ length: 200 }).notNull(),
    /** The branch the due belongs to: its AR or AP line sits there. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "opening_dues_location_id_fkey" }),
    day: date().notNull(),
    /** The start of `day` in the business timezone: the journal's date. */
    date: at().notNull(),
    /** When it falls due. */
    dueDay: date().notNull(),
    amount: money().notNull(),
    /** What is still owed of it. */
    due: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "opening_dues_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "opening_dues_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("opening_dues_number_key").on(t.number),
    index("opening_dues_party_idx").on(t.partyType, t.partyId, t.status, t.due),
    index("opening_dues_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    uniqueIndex("opening_dues_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("opening_dues_party_type_check", oneOf(t.partyType, OPENING_DUE_PARTIES)),
    check("opening_dues_amount_check", sql`${t.amount} >= 0`),
    check("opening_dues_due_check", sql`${t.due} >= 0`),
    check("opening_dues_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

/**
 * An expense: rent, salaries, electricity. Entered by hand and editable, so
 * NOT append-only; an edit that moves money posts a reversal and a fresh
 * journal (`revision` rides in its key). Voided, never deleted.
 *
 * - Paid: `paidAccountId`. Unpaid: a payable, paid later by a settlement
 *   (`settlement*`, `settledBy*`; absent while `settlementPaidAt` is NULL).
 * - Recurring: a template has `recurringEnabled`; a copy names its template
 *   (`recurringTemplateId`), one per template per day. `recurringEnabled` is
 *   NULL when the expense has no schedule at all (Mongo's `recurring: null`).
 */
export const expenses = table(
  "expenses",
  {
    _id: idPk(),
    number: text().notNull(),
    /** The business day the cost was incurred: what every report groups by. */
    day: date().notNull(),
    /** The start of `day` in the business timezone: the journal's date. */
    date: at().notNull(),
    /** The branch whose cost it is; NULL for the whole business (head office). */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "expenses_location_id_fkey" }),
    /** The expense account debited. */
    categoryAccountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    amount: money().notNull(),
    /**
     * The input tax inside `amount` (G13): VAT on the electricity bill, the
     * rent. The category is charged `amount − taxAmount`, the rest is
     * reclaimable. 0: none.
     */
    taxAmount: money().notNull().default(0),
    /** The tax as worked out, rate by rate (the tax report splits it by rate); null without tax. */
    tax: jsonb().$type<PurchaseTaxSnapshot>(),
    currency: varchar({ length: 3 }).notNull(),
    description: varchar({ length: 300 }).notNull(),
    /** Who was paid, in words. */
    payee: varchar({ length: 200 }),
    /** The account the money left; NULL while the bill is unpaid. */
    paidAccountId: idRef().references(() => ledgerAccounts._id),
    /** The branch whose cash `paidAccountId` is; none = `locationId`. */
    paidLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "expenses_paid_location_id_fkey" }),
    reference: varchar({ length: 120 }),
    receipt: jsonb().$type<ExpenseReceiptFile>(),
    // `settlement`: the later payment of an unpaid bill.
    settlementPaidAt: at(),
    /** The cash or bank account the bill was paid from. */
    settlementAccountId: idRef().references(() => ledgerAccounts._id),
    /** The branch whose cash that account is; none = the expense's branch. */
    settlementLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "expenses_settlement_location_id_fkey" }),
    /** `settlement.sequence`: rides in the journal key, so a payment undone and redone is new. */
    settlementSeq: integer(),
    settledByUserId: idRef().references((): AnyPgColumn => users.id, { name: "expenses_settled_by_user_id_fkey" }),
    settledByName: varchar({ length: 120 }),
    /** How many payments this bill has had recorded, undone ones included. */
    settlementSequence: integer().notNull().default(0),
    // `recurring`: the schedule of a template, or the template of a copy.
    recurringEnabled: boolean(),
    recurringInterval: text().$type<RecurringInterval>(),
    /** The next business day a copy should be created for. */
    recurringNextDueDay: date(),
    /** No copy is created for a day after this. */
    recurringEndsDay: date(),
    /** The template that produced this row, on a copy. */
    recurringTemplateId: idRef().references((): AnyPgColumn => expenses._id),
    /** On a template: each copy is marked paid from the template's account. NULL on templates older than the switch. */
    recurringAutoPay: boolean(),
    /** On a copy left unpaid: the template's paid-from account, offered first. */
    recurringSuggestedAccountId: idRef().references(() => ledgerAccounts._id),
    note: varchar({ length: 1000 }),
    /** Corrections that moved money; rides in the journal key. */
    revision: integer().notNull().default(0),
    /** Every save: an edit names the version it read (409 when stale). */
    version: integer().notNull().default(0),
    status: text().$type<ExpenseStatus>().notNull().default("active"),
    voidedAt: at(),
    voidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "expenses_voided_by_user_id_fkey" }),
    voidedByName: varchar({ length: 120 }),
    voidReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "expenses_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    updatedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "expenses_updated_by_user_id_fkey" }),
    updatedByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("expenses_number_key").on(t.number),
    // The list and every report: a period, newest first.
    index("expenses_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("expenses_location_day_idx").on(t.locationId, t.day.desc().nullsFirst()),
    // Expense by category.
    index("expenses_category_day_idx").on(t.categoryAccountId, t.day.desc().nullsFirst()),
    // Unpaid bills (the payables list and AP aging).
    index("expenses_unpaid_idx").on(t.paidAccountId, t.settlementSeq, t.status),
    // The recurring sweep: templates whose next copy is due.
    index("expenses_recurring_due_idx").on(t.recurringEnabled, t.recurringNextDueDay),
    // One copy per template per day.
    uniqueIndex("expenses_recurring_template_day_key")
      .on(t.recurringTemplateId, t.day)
      .where(sql`${t.recurringTemplateId} is not null`),
    uniqueIndex("expenses_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("expenses_amount_check", sql`${t.amount} > 0`),
    check("expenses_tax_amount_check", sql`${t.taxAmount} >= 0 and ${t.taxAmount} < ${t.amount}`),
    check("expenses_status_check", oneOf(t.status, EXPENSE_STATUSES)),
    check("expenses_settlement_sequence_check", sql`${t.settlementSequence} >= 0`),
    check("expenses_revision_check", sql`${t.revision} >= 0`),
    check("expenses_version_check", sql`${t.version} >= 0`),
    check("expenses_settlement_check", sql`${allOrNone(t.settlementPaidAt, t.settlementAccountId, t.settlementSeq)} and (${t.settlementSeq} is null or ${t.settlementSeq} >= 1)`),
    check(
      "expenses_recurring_check",
      sql`${allOrNone(t.recurringEnabled, t.recurringInterval)} and (${t.recurringEnabled} is not null or (${t.recurringNextDueDay} is null and ${t.recurringEndsDay} is null and ${t.recurringTemplateId} is null and ${t.recurringAutoPay} is null and ${t.recurringSuggestedAccountId} is null))`,
    ),
    check("expenses_recurring_interval_check", nullOrOneOf(t.recurringInterval, RECURRING_INTERVALS)),
  ],
);

// ---------------------------------------------------------------------------
// Money between the business's own accounts, owners and lenders
// ---------------------------------------------------------------------------

/**
 * Money moved between two of the business's own money accounts. One
 * journal; never edited, a mistake is a reversal.
 */
export const fundTransfers = table(
  "fund_transfers",
  {
    _id: idPk(),
    number: text().notNull(),
    /** When the money moved. */
    transferredAt: at().notNull(),
    fromAccountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    toAccountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** The branch it was done at; NULL for the whole business. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "fund_transfers_location_id_fkey" }),
    /** The branch whose cash each side is; none = `locationId`. */
    fromLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "fund_transfers_from_location_id_fkey" }),
    toLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "fund_transfers_to_location_id_fkey" }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fund_transfers_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fund_transfers_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("fund_transfers_number_key").on(t.number),
    index("fund_transfers_transferred_id_idx").on(t.transferredAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("fund_transfers_from_account_idx").on(t.fromAccountId, t.transferredAt.desc().nullsFirst()),
    index("fund_transfers_to_account_idx").on(t.toAccountId, t.transferredAt.desc().nullsFirst()),
    index("fund_transfers_location_idx").on(t.locationId, t.transferredAt.desc().nullsFirst()),
    uniqueIndex("fund_transfers_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("fund_transfers_amount_check", sql`${t.amount} > 0`),
    check("fund_transfers_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

/**
 * A loan the business received (Money review gap 16). Never edited: reversed
 * (once every repayment on it is) and entered again. `repaidPrincipal`,
 * `interestPaid` and `repaymentSeq` move with each repayment and its reversal.
 */
export const loans = table(
  "loans",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    lenderName: varchar({ length: 120 }).notNull(),
    day: date().notNull(),
    receivedAt: at().notNull(),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** The money account it landed in. */
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "loans_account_location_id_fkey" }),
    /** The branch it was taken at; NULL for the whole business. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "loans_location_id_fkey" }),
    /** Yearly interest in percent, for the record only. */
    interestRate: rate(),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "loans_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    /** The principal and interest of the repayments still posted. */
    repaidPrincipal: money().notNull().default(0),
    interestPaid: money().notNull().default(0),
    /** The last repayment's `seq`. */
    repaymentSeq: integer().notNull().default(0),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "loans_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("loans_number_key").on(t.number),
    index("loans_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("loans_location_day_idx").on(t.locationId, t.day.desc().nullsFirst()),
    uniqueIndex("loans_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("loans_amount_check", sql`${t.amount} > 0`),
    check("loans_interest_rate_check", sql`${t.interestRate} is null or (${t.interestRate} >= 0 and ${t.interestRate} <= 1000)`),
    check("loans_status_check", oneOf(t.status, POSTED_STATUSES)),
    check("loans_repaid_principal_check", sql`${t.repaidPrincipal} >= 0`),
    check("loans_interest_paid_check", sql`${t.interestPaid} >= 0`),
    check("loans_repayment_seq_check", sql`${t.repaymentSeq} >= 0`),
  ],
);

/**
 * A repayment of a loan (`Loan.repayments`): principal (lowers what is owed)
 * and interest (an expense). Its id rides in the journal key; a wrong one is
 * reversed on its own. `seq` is 1, 2, 3… within the loan.
 */
export const loanRepayments = table(
  "loan_repayments",
  {
    _id: idPk(),
    loanId: idRef()
      .notNull()
      .references(() => loans._id, { onDelete: "cascade" }),
    seq: integer().notNull(),
    day: date().notNull(),
    paidAt: at().notNull(),
    principal: money().notNull(),
    interest: money().notNull(),
    /** The money account it was paid from. */
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** The branch whose cash the account is; none = the loan's branch. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "loan_repayments_account_location_id_fkey" }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "loan_repayments_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "loan_repayments_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
  },
  (t) => [
    // The loan's repayments in order; `seq` is taken from `loans.repayment_seq`, so it never repeats.
    uniqueIndex("loan_repayments_loan_seq_key").on(t.loanId, t.seq),
    check("loan_repayments_seq_check", sql`${t.seq} >= 1`),
    check("loan_repayments_principal_check", sql`${t.principal} >= 0`),
    check("loan_repayments_interest_check", sql`${t.interest} >= 0`),
    check("loan_repayments_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

/**
 * Owner's money (Money review gap 16): capital put in, or a drawing taken
 * out. One journal each; never edited, a mistake is reversed.
 */
export const ownerMoney = table(
  "owner_money",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    kind: text().$type<OwnerMoneyKind>().notNull(),
    day: date().notNull(),
    movedAt: at().notNull(),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** The branch whose cash the account is; none = `locationId`. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "owner_money_account_location_id_fkey" }),
    /** The branch it was done at; NULL for the whole business. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "owner_money_location_id_fkey" }),
    /** Which owner or partner, free text. */
    ownerName: varchar({ length: 120 }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "owner_money_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "owner_money_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("owner_money_number_key").on(t.number),
    index("owner_money_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("owner_money_location_day_idx").on(t.locationId, t.day.desc().nullsFirst()),
    uniqueIndex("owner_money_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("owner_money_kind_check", oneOf(t.kind, OWNER_MONEY_KINDS)),
    check("owner_money_amount_check", sql`${t.amount} > 0`),
    check("owner_money_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

/** What a tax settlement cleared at one branch (none: head office), each signed as the account's balance reads. */
export interface TaxSettlementBranchJson {
  locationId: string | null;
  output: number;
  input: number;
  withholding: number;
}

/**
 * A tax period settled (G15): the output tax owed, less the input tax
 * reclaimed (plus any withholding tax held back from suppliers), paid to the
 * authority from a cash or bank account — or, below zero, a refund received
 * into it. One journal clears each tax account's balance as of `periodTo`,
 * branch by branch (`byBranch`); never edited, a mistake is reversed.
 */
export const taxSettlements = table(
  "tax_settlements",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    /** The business day the money moved. */
    day: date().notNull(),
    paidAt: at().notNull(),
    /** The period settled: the balances are as of `periodTo`'s end. */
    periodFrom: date().notNull(),
    periodTo: date().notNull(),
    /** The output tax cleared (the balance of `output_tax_payable`; below zero when more went back than was charged). */
    outputTax: money().notNull(),
    /** The input tax cleared (the balance of `input_tax_receivable`). */
    inputTax: money().notNull(),
    /** The withholding tax paid over (the balance of `withholding_tax_payable`); 0 when not included. */
    withholdingTax: money().notNull().default(0),
    /** outputTax − inputTax + withholdingTax: paid when above zero, a refund received when below. */
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    byBranch: jsonb().$type<TaxSettlementBranchJson[]>().notNull().default([]),
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** The branch whose cash the account is; none = the whole business. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "tax_settlements_account_location_id_fkey" }),
    /** The authority's reference: a return or payment number. */
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "tax_settlements_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "tax_settlements_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("tax_settlements_number_key").on(t.number),
    index("tax_settlements_day_id_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    uniqueIndex("tax_settlements_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("tax_settlements_period_check", sql`${t.periodFrom} <= ${t.periodTo}`),
    check("tax_settlements_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

// ---------------------------------------------------------------------------
// Fixed assets
// ---------------------------------------------------------------------------

/**
 * A fixed asset whose cost is written off over its useful life. The money
 * columns never change once saved: a mistake is voided (`voided*`) and
 * entered again. Its name and description stay editable.
 */
export const fixedAssets = table(
  "fixed_assets",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    description: varchar({ length: 500 }),
    /** The branch it is at; NULL for the whole business. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "fixed_assets_location_id_fkey" }),
    /** The fixed-asset account debited with its cost. */
    assetAccountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    acquiredDay: date().notNull(),
    /** The start of that day in the business timezone: the acquisition journal's date. */
    acquiredAt: at().notNull(),
    cost: money().notNull(),
    salvageValue: money().notNull().default(0),
    usefulLifeMonths: integer().notNull(),
    /** The first month written off, "YYYY-MM". */
    depreciationStart: varchar({ length: 7 }).notNull(),
    method: text().$type<(typeof FIXED_ASSET_METHODS)[number]>().notNull().default("straight_line"),
    funding: text().$type<(typeof FIXED_ASSET_FUNDING)[number]>().notNull(),
    /** Paid: the cash or bank account the money left. */
    paidAccountId: idRef().references(() => ledgerAccounts._id),
    /** The branch whose cash it left. */
    paidLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "fixed_assets_paid_location_id_fkey" }),
    currency: varchar({ length: 3 }).notNull(),
    status: text().$type<FixedAssetStatus>().notNull().default("active"),
    // `disposal`: sold or scrapped.
    disposalDay: date(),
    disposalAt: at(),
    disposalProceeds: money(),
    disposalAccountId: idRef().references(() => ledgerAccounts._id),
    disposalAccountLocationId: idRef()
      .references((): AnyPgColumn => locations._id, { name: "fixed_assets_disposal_account_location_id_fkey" }),
    disposalNote: varchar({ length: 500 }),
    disposalByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fixed_assets_disposal_by_user_id_fkey" }),
    disposalByName: varchar({ length: 200 }),
    // `voided`: entered by mistake, every journal reversed.
    voidedAt: at(),
    voidedReason: varchar({ length: 500 }),
    voidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fixed_assets_voided_by_user_id_fkey" }),
    voidedByName: varchar({ length: 200 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "fixed_assets_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 200 }),
    requestKey: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("fixed_assets_number_key").on(t.number),
    index("fixed_assets_status_acquired_idx").on(t.status, t.acquiredDay.desc().nullsFirst()),
    uniqueIndex("fixed_assets_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("fixed_assets_cost_check", sql`${t.cost} >= 0`),
    check("fixed_assets_salvage_value_check", sql`${t.salvageValue} >= 0`),
    check("fixed_assets_useful_life_check", sql`${t.usefulLifeMonths} between 1 and 600`),
    check("fixed_assets_depreciation_start_check", isMonth(t.depreciationStart)),
    check("fixed_assets_method_check", oneOf(t.method, FIXED_ASSET_METHODS)),
    check("fixed_assets_funding_check", oneOf(t.funding, FIXED_ASSET_FUNDING)),
    check("fixed_assets_status_check", oneOf(t.status, FIXED_ASSET_STATUSES)),
    check("fixed_assets_disposal_check", sql`${allOrNone(t.disposalDay, t.disposalAt, t.disposalProceeds)} and (${t.disposalProceeds} is null or ${t.disposalProceeds} >= 0)`),
    check("fixed_assets_voided_check", allOrNone(t.voidedAt, t.voidedReason)),
  ],
);

// ---------------------------------------------------------------------------
// Bank reconciliation
// ---------------------------------------------------------------------------

/**
 * One bank statement ticked against one bank account of the chart. A draft
 * is being ticked (at most one per account); a completed one balanced when it
 * was finished. Journals are never touched: a line is cleared because a
 * reconciliation names it.
 */
export const bankReconciliations = table(
  "bank_reconciliations",
  {
    _id: idPk(),
    accountId: idRef()
      .notNull()
      .references(() => ledgerAccounts._id),
    /** The statement's last day. */
    statementDay: date().notNull(),
    /** What the statement says the bank held at the end of that day. */
    statementBalance: money().notNull(),
    /** The previous completed statement's balance (0 for the first). */
    openingBalance: money().notNull().default(0),
    /** The previous completed statement's day, NULL for the first. */
    previousDay: date(),
    currency: varchar({ length: 3 }).notNull(),
    status: text().$type<BankReconciliationStatus>().notNull().default("draft"),
    note: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "bank_reconciliations_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 200 }),
    completedAt: at(),
    completedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "bank_reconciliations_completed_by_user_id_fkey" }),
    completedByName: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    // One draft per account: two drafts would clear one line twice.
    uniqueIndex("bank_reconciliations_draft_key").on(t.accountId).where(sql`${t.status} = 'draft'`),
    // The account's history, newest first.
    index("bank_reconciliations_account_status_day_idx").on(t.accountId, t.status, t.statementDay.desc().nullsFirst()),
    check("bank_reconciliations_status_check", oneOf(t.status, BANK_RECONCILIATION_STATUSES)),
  ],
);

/**
 * A journal line a reconciliation ticked (`BankReconciliation.cleared`). A
 * set, not a list: a line is ticked once per reconciliation, so the pair is
 * the key.
 */
export const bankReconciliationLines = table(
  "bank_reconciliation_lines",
  {
    reconciliationId: idRef().notNull(),
    journalId: idRef()
      .notNull()
      .references(() => journals._id),
    lineId: idRef()
      .notNull()
      .references(() => journalLines._id),
    /** The journal's business day (a statement moved earlier lets go of the lines after it). */
    day: date().notNull(),
    /** What the line moved: + into the bank (a debit), − out of it. */
    amount: money().notNull(),
  },
  (t) => [
    primaryKey({ name: "bank_reconciliation_lines_pkey", columns: [t.reconciliationId, t.lineId] }),
    // Named by hand: the generated name is longer than PostgreSQL's 63 characters.
    foreignKey({
      name: "bank_reconciliation_lines_reconciliation_id_fkey",
      columns: [t.reconciliationId],
      foreignColumns: [bankReconciliations._id],
    }).onDelete("cascade"),
    // "Is this line already cleared?"
    index("bank_reconciliation_lines_line_idx").on(t.lineId),
  ],
);

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------

/**
 * A posting that failed and waits to be tried again (D-E20): one row per
 * event and document. `pnpm accounting:reconcile` drains the rows due and
 * deletes each one that posts.
 */
export const accountingRecoveries = table(
  "accounting_recoveries",
  {
    _id: idPk(),
    /** `<event>:<sourceId>`. */
    key: varchar({ length: 300 }).notNull(),
    event: varchar({ length: 60 }).notNull(),
    sourceId: varchar({ length: 240 }).notNull(),
    attempts: integer().notNull().default(0),
    error: varchar({ length: 2000 }).notNull().default(""),
    lastAttemptAt: at().notNull(),
    nextAttemptAt: at().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("accounting_recoveries_key_key").on(t.key),
    index("accounting_recoveries_next_attempt_idx").on(t.nextAttemptAt, t._id),
    check("accounting_recoveries_attempts_check", sql`${t.attempts} >= 0`),
  ],
);
