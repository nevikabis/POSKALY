import "server-only";

import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { byBytes, sameInstant } from "@/lib/access/pg-helpers";
import { audit } from "@/lib/audit";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { bankReconciliationLines, bankReconciliations, journalLines, journals, ledgerAccounts } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertWholeBusiness, seesWholeBusiness, type AccountingActor, type AccountingViewer } from "@/lib/accounting/accounting-actor";
import { ensureSystemAccounts } from "@/lib/accounting/accounts";
import { actorValues, idOf } from "@/lib/accounting/books-db";
import {
  accountRecordOf,
  bankReconciliationRecordOf,
  bankReconciliationRecordsOf,
  type AccountRecord,
  type BankReconciliationRecord,
  type ClearedLineRecord,
} from "@/lib/accounting/books-records";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { isDuplicateKey } from "@/lib/accounting/money-docs";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * Bank reconciliation (gap 2 of the 2026-10-19 accounting review): the bank's
 * statement ticked, line by line, against a bank account of the chart, until
 * the books and the bank agree.
 *
 * 1. Start: the statement's last day and the balance it shows then.
 * 2. Tick every line the statement shows (a deposit, a payment, a charge).
 *    What the last finished statement closed on, plus what is ticked, must
 *    come to the statement's balance: the difference is shown as it goes.
 * 3. Finish when the difference is 0. Lines left unticked (a cheque not yet
 *    cashed, a deposit the bank had not booked) wait for the next statement.
 *
 * A difference that is the bank's own doing (its charges, interest the
 * books never heard of) is booked first, as a journal: it then shows as a
 * line to tick. Nothing here posts or changes a journal.
 *
 * Who: `accounting.view` reads, `accounting.journal` reconciles; both for a
 * person who sees the whole business, since a bank account's lines belong to
 * every branch.
 */

const OBJECT_ID = /^[0-9a-f]{24}$/i;
/** Lines one statement ticks, at most. */
const RECONCILIATION_MAX_LINES = 5000;
/** The open lines one screen shows, oldest first. */
const LINES_SHOWN = 2000;
const HISTORY_SHOWN = 24;

export interface ReconcileAccountOption {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
}

export interface ReconcileLine {
  journalId: string;
  lineId: string;
  number: string;
  day: string;
  memo: string;
  lineMemo: string;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  /** + into the bank, − out of it. */
  amount: number;
  /** Ticked on this statement. */
  cleared: boolean;
}

export interface ReconciliationView {
  id: string;
  status: BankReconciliationRecord["status"];
  statementDay: string;
  statementBalance: number;
  openingBalance: number;
  previousDay: string | null;
  /** What the ticked lines moved: in, out, and together. */
  clearedIn: number;
  clearedOut: number;
  clearedCount: number;
  /** Statement balance − (opening + ticked): 0 is reconciled. */
  difference: number;
  note: string | null;
  createdBy: string | null;
  completedAt: string | null;
  completedBy: string | null;
}

export interface ReconciliationWorkspace {
  account: ReconcileAccountOption;
  currency: string;
  /** The account's balance in the books, today. */
  bookBalance: number;
  /** The latest finished statement. */
  last: ReconciliationView | null;
  draft: ReconciliationView | null;
  /** With a draft: every line up to its statement day that no finished statement ticked. */
  lines: ReconcileLine[];
  /** More open lines than the screen shows. */
  truncated: boolean;
  history: ReconciliationView[];
  /** May the viewer start, tick, finish, undo. */
  canEdit: boolean;
  /** The business's today. */
  today: string;
}

function canReconcile(viewer: Pick<AccountingViewer, "permissions" | "scope">): boolean {
  return hasPermission(viewer.permissions, "accounting.journal") && seesWholeBusiness(viewer);
}

function assertCanReconcile(actor: Pick<AccountingViewer, "permissions" | "scope">): void {
  assertWholeBusiness(actor, "reconcile a bank account");
  if (!hasPermission(actor.permissions, "accounting.journal")) throw new AuthorizationError("You cannot reconcile bank accounts");
}

const units = (value: number) => Math.round(value * 1e6);

function viewOf(doc: BankReconciliationRecord, currency: string): ReconciliationView {
  const q = (value: number) => quantizeToCurrency(value, currency);
  let into = 0;
  let out = 0;
  for (const line of doc.cleared) {
    if (line.amount >= 0) into += line.amount;
    else out -= line.amount;
  }
  return {
    id: doc._id,
    status: doc.status,
    statementDay: doc.statementDay,
    statementBalance: doc.statementBalance,
    openingBalance: doc.openingBalance,
    previousDay: doc.previousDay ?? null,
    clearedIn: q(into),
    clearedOut: q(out),
    clearedCount: doc.cleared.length,
    difference: q(doc.statementBalance - (doc.openingBalance + into - out)),
    note: doc.note ?? null,
    createdBy: doc.createdBy?.name ?? null,
    completedAt: doc.completedAt ? new Date(doc.completedAt).toISOString() : null,
    completedBy: doc.completedBy?.name ?? null,
  };
}

/** The bank accounts a statement can be ticked against, by code. */
export async function reconcilableAccounts(): Promise<ReconcileAccountOption[]> {
  await ensureSystemAccounts();
  const rows = await getDb()
    .select()
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.subtype, "bank"), eq(ledgerAccounts.isActive, true)))
    .orderBy(asc(byBytes(ledgerAccounts.code)));
  return rows.map((row) => optionOf(accountRecordOf(row)));
}

function optionOf(row: AccountRecord): ReconcileAccountOption {
  return { id: row._id, code: row.code, name: row.name, systemKey: row.systemKey ?? null };
}

async function requireBankAccount(accountId: string): Promise<AccountRecord> {
  const [row] = OBJECT_ID.test(accountId) ? await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(accountId))).limit(1) : [];
  if (!row) throw new NotFoundError("Account");
  const account = accountRecordOf(row);
  if (account.subtype !== "bank") throw new ValidationError({ accountId: [`Account ${account.code} is not a bank account`] });
  return account;
}

async function reconciliationsWhere(where: SQL, { limit }: { limit?: number } = {}): Promise<BankReconciliationRecord[]> {
  const db = getDb();
  const query = db
    .select()
    .from(bankReconciliations)
    .where(where)
    .orderBy(desc(bankReconciliations.statementDay), sql`${bankReconciliations.completedAt} desc nulls last`);
  return bankReconciliationRecordsOf(db, limit === undefined ? await query : await query.limit(limit));
}

async function latestCompleted(accountId: string): Promise<BankReconciliationRecord | null> {
  const [last] = await reconciliationsWhere(and(eq(bankReconciliations.accountId, accountId), eq(bankReconciliations.status, "completed"))!, { limit: 1 });
  return last ?? null;
}

/**
 * The lines a finished statement of the account, other than `except`,
 * already ticked: a condition on `journal_lines`.
 */
function notClearedElsewhere(accountId: string, except?: string): SQL {
  return sql`not exists (
    select 1 from ${bankReconciliationLines}
    join ${bankReconciliations} on ${bankReconciliations._id} = ${bankReconciliationLines.reconciliationId}
    where ${bankReconciliationLines.lineId} = ${journalLines._id}
      and ${bankReconciliations.accountId} = ${accountId}
      and ${bankReconciliations.status} = 'completed'
      ${except ? sql`and ${bankReconciliations._id} <> ${except}` : sql``}
  )`;
}

interface RawLine {
  journalId: string;
  number: string;
  day: string;
  memo: string | null;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  line: { _id: string; debit: number; credit: number; memo: string | null };
}

/** The account's journal lines up to a day, oldest first: only the ids given, or those no other finished statement ticked. */
async function accountLines(
  accountId: string,
  { upTo, notClearedBy, only, limit }: { upTo?: string; notClearedBy?: { except: string }; only?: string[]; limit?: number },
): Promise<RawLine[]> {
  const conditions: Array<SQL | undefined> = [eq(journalLines.accountId, accountId), upTo ? sql`${journalLines.day} <= ${upTo}` : undefined];
  if (only) conditions.push(only.length ? inArray(journalLines._id, only) : sql`false`);
  if (notClearedBy) conditions.push(notClearedElsewhere(accountId, notClearedBy.except));
  const query = getDb()
    .select({
      journalId: journals._id,
      number: journals.number,
      day: journalLines.day,
      memo: journals.memo,
      sourceKind: journals.sourceKind,
      sourceId: journals.sourceId,
      sourceRef: journals.sourceRef,
      lineId: journalLines._id,
      debit: journalLines.debit,
      credit: journalLines.credit,
      lineMemo: journalLines.memo,
    })
    .from(journalLines)
    .innerJoin(journals, eq(journals._id, journalLines.journalId))
    .where(and(...conditions))
    .orderBy(asc(journalLines.day), asc(journalLines.journalId), asc(journalLines.position));
  const rows = limit ? await query.limit(limit) : await query;
  return rows.map((row) => ({
    journalId: row.journalId,
    number: row.number,
    day: row.day,
    memo: row.memo,
    source: { kind: row.sourceKind, id: row.sourceId ?? null, ref: row.sourceRef ?? null },
    line: { _id: row.lineId, debit: Number(row.debit), credit: Number(row.credit), memo: row.lineMemo },
  }));
}

const signed = (line: RawLine["line"]) => (Number(line.debit) || 0) - (Number(line.credit) || 0);

/** Everything the reconciliation screen of one bank account shows. */
export async function reconciliationWorkspace(accountId: string, viewer: AccountingViewer, now = new Date()): Promise<ReconciliationWorkspace> {
  assertWholeBusiness(viewer, "reconcile a bank account");
  const account = await requireBankAccount(accountId);
  const { currency, timezone } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const today = businessDay(now, timezone);
  const [[draftDoc], history, [book]] = await Promise.all([
    reconciliationsWhere(and(eq(bankReconciliations.accountId, account._id), eq(bankReconciliations.status, "draft"))!, { limit: 1 }),
    reconciliationsWhere(and(eq(bankReconciliations.accountId, account._id), eq(bankReconciliations.status, "completed"))!, { limit: HISTORY_SHOWN }),
    getDb()
      .select({ debit: sql<string | null>`sum(${journalLines.debit})`, credit: sql<string | null>`sum(${journalLines.credit})` })
      .from(journalLines)
      .where(and(eq(journalLines.accountId, account._id), sql`${journalLines.day} <= ${today}`)),
  ]);

  let lines: ReconcileLine[] = [];
  let truncated = false;
  if (draftDoc) {
    const ticked = new Set(draftDoc.cleared.map((line) => line.lineId));
    const raw = await accountLines(account._id, {
      upTo: draftDoc.statementDay,
      notClearedBy: { except: draftDoc._id },
      limit: LINES_SHOWN + 1,
    });
    truncated = raw.length > LINES_SHOWN;
    lines = raw.slice(0, LINES_SHOWN).map((row) => ({
      journalId: row.journalId,
      lineId: row.line._id,
      number: row.number,
      day: row.day,
      memo: row.memo ?? "",
      lineMemo: row.line.memo ?? "",
      source: row.source,
      amount: q(signed(row.line)),
      cleared: ticked.has(row.line._id),
    }));
  }

  const debit = book?.debit ? parseNumeric(book.debit) : 0;
  const credit = book?.credit ? parseNumeric(book.credit) : 0;
  return {
    account: optionOf(account),
    currency,
    bookBalance: q(debit - credit),
    last: history[0] ? viewOf(history[0], currency) : null,
    draft: draftDoc ? viewOf(draftDoc, currency) : null,
    lines,
    truncated,
    history: history.map((doc) => viewOf(doc, currency)),
    canEdit: canReconcile(viewer),
    today,
  };
}

function readStatement(input: { statementDay?: unknown; statementBalance?: unknown }, today: string, currency: string, previousDay: string | null) {
  const problems: Record<string, string[]> = {};
  const day = typeof input.statementDay === "string" ? input.statementDay : "";
  if (!isDay(day)) problems.statementDay = ["Choose the statement's last day"];
  else if (day > today) problems.statementDay = ["A statement cannot end after today"];
  else if (previousDay && day <= previousDay) problems.statementDay = [`The last statement ended on ${previousDay}: choose a later day`];
  const balance = Number(input.statementBalance);
  if (!Number.isFinite(balance)) problems.statementBalance = ["Type the balance the statement shows"];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return { day, balance: quantizeToCurrency(balance, currency) };
}

async function reconciliationOf(id: string): Promise<BankReconciliationRecord> {
  const [doc] = OBJECT_ID.test(id) ? await reconciliationsWhere(eq(bankReconciliations._id, idOf(id)), { limit: 1 }) : [];
  if (!doc) throw new NotFoundError("Reconciliation");
  return doc;
}

/** An account's code and name, for the activity log. */
async function accountName(accountId: string): Promise<{ code: string; name: string } | null> {
  const [row] = await getDb().select({ code: ledgerAccounts.code, name: ledgerAccounts.name }).from(ledgerAccounts).where(eq(ledgerAccounts._id, accountId)).limit(1);
  return row ?? null;
}

/** Starts a statement: its last day and balance. One draft per account. */
export async function startReconciliation(
  input: { accountId: string; statementDay: string; statementBalance: number; note?: string | null },
  actor: AccountingActor,
  now = new Date(),
): Promise<ReconciliationView> {
  assertCanReconcile(actor);
  const account = await requireBankAccount(input.accountId);
  if (account.isActive === false) throw new ValidationError({ accountId: [`Account ${account.code} is deactivated`] });
  const { currency, timezone } = await accountingContext();
  const last = await latestCompleted(account._id);
  const statement = readStatement(input, businessDay(now, timezone), currency, last?.statementDay ?? null);
  let doc: BankReconciliationRecord;
  try {
    const createdBy = actorValues(actor);
    const [row] = await getDb()
      .insert(bankReconciliations)
      .values({
        accountId: account._id,
        statementDay: statement.day,
        statementBalance: statement.balance,
        openingBalance: last?.statementBalance ?? 0,
        previousDay: last?.statementDay ?? null,
        currency,
        status: "draft",
        note: input.note?.trim() || null,
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
      })
      .returning();
    doc = bankReconciliationRecordOf(row!, []);
  } catch (error) {
    if (isDuplicateKey(error)) throw new ConflictError("A statement of this account is already being ticked: finish or discard it first");
    throw error;
  }
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "account",
    resourceId: account._id,
    resourceName: `${account.code} ${account.name}`,
    changes: { summary: `Started reconciling ${account.code} ${account.name} to the statement of ${statement.day} (${statement.balance} ${currency})` },
  });
  return viewOf(doc, currency);
}

/**
 * Ticks and unticks lines of a draft, and changes its statement day or
 * balance. A line ticks only when it is on the account, dated by the
 * statement day, and no finished statement ticked it. Moving the day earlier
 * lets go of the ticked lines after it.
 */
export async function updateReconciliation(
  id: string,
  input: { tick?: string[]; untick?: string[]; statementDay?: string; statementBalance?: number; note?: string | null },
  actor: AccountingActor,
  now = new Date(),
): Promise<ReconciliationView> {
  assertCanReconcile(actor);
  const doc = await reconciliationOf(id);
  if (doc.status !== "draft") throw new ConflictError("This statement is finished: undo it to change it");
  const { currency, timezone } = await accountingContext();

  let statementDay = doc.statementDay;
  let statementBalance = doc.statementBalance;
  if (input.statementDay !== undefined || input.statementBalance !== undefined) {
    const statement = readStatement(
      { statementDay: input.statementDay ?? doc.statementDay, statementBalance: input.statementBalance ?? doc.statementBalance },
      businessDay(now, timezone),
      currency,
      doc.previousDay ?? null,
    );
    statementDay = statement.day;
    statementBalance = statement.balance;
  }

  const untick = new Set((input.untick ?? []).filter((value) => OBJECT_ID.test(value)).map((value) => value.toLowerCase()));
  let cleared: ClearedLineRecord[] = doc.cleared.filter((line) => !untick.has(line.lineId) && line.day <= statementDay);
  const have = new Set(cleared.map((line) => line.lineId));
  const wanted = [...new Set((input.tick ?? []).filter((value) => OBJECT_ID.test(value)).map((value) => value.toLowerCase()))].filter((value) => !have.has(value));
  if (wanted.length > 0) {
    // The lines asked for, on this account by the statement day, and not ticked by another finished statement.
    const found = await accountLines(doc.accountId, { upTo: statementDay, only: wanted });
    const open = new Set((await accountLines(doc.accountId, { upTo: statementDay, only: wanted, notClearedBy: { except: doc._id } })).map((row) => row.line._id));
    const elsewhere = new Set(found.filter((row) => !open.has(row.line._id)).map((row) => row.line._id));
    const byId = new Map(found.map((row) => [row.line._id, row]));
    const refused = wanted.filter((value) => !byId.has(value) || elsewhere.has(value));
    if (refused.length > 0) {
      throw new ValidationError({ tick: [`${refused.length} of the lines are not on this account by ${statementDay}, or another statement ticked them`] });
    }
    cleared = [
      ...cleared,
      ...wanted.map((value) => {
        const row = byId.get(value)!;
        return { journalId: row.journalId, lineId: row.line._id, day: row.day, amount: quantizeToCurrency(signed(row.line), currency) };
      }),
    ];
  }
  if (cleared.length > RECONCILIATION_MAX_LINES) throw new ValidationError({ tick: [`A statement ticks at most ${RECONCILIATION_MAX_LINES} lines`] });

  const saved = await withTransaction("accounting.bank_reconciliation", async (tx) => {
    // The version read: a tick from another tab in between is not overwritten (the screen reloads on 409).
    const [row] = await tx
      .update(bankReconciliations)
      .set({
        statementDay,
        statementBalance,
        ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
      })
      .where(and(eq(bankReconciliations._id, doc._id), eq(bankReconciliations.status, "draft"), sameInstant(bankReconciliations.updatedAt, doc.updatedAt)))
      .returning();
    if (!row) return null;
    await tx.delete(bankReconciliationLines).where(eq(bankReconciliationLines.reconciliationId, doc._id));
    for (let start = 0; start < cleared.length; start += 1000) {
      await tx.insert(bankReconciliationLines).values(
        cleared.slice(start, start + 1000).map((line) => ({ reconciliationId: doc._id, journalId: line.journalId, lineId: line.lineId, day: line.day, amount: line.amount })),
      );
    }
    return bankReconciliationRecordOf(row, cleared);
  });
  if (!saved) throw new ConflictError("Someone else changed this statement meanwhile: reload it");
  return viewOf(saved, currency);
}

/** Finishes a draft whose difference is 0. */
export async function completeReconciliation(id: string, actor: AccountingActor): Promise<ReconciliationView> {
  assertCanReconcile(actor);
  const doc = await reconciliationOf(id);
  if (doc.status !== "draft") throw new ConflictError("This statement is already finished");
  const { currency } = await accountingContext();
  const view = viewOf(doc, currency);
  if (units(view.difference) !== 0) {
    throw new ValidationError({ difference: [`The ticked lines are ${view.difference} ${currency} away from the statement: tick or untick until the difference is 0`] });
  }
  // A statement finished elsewhere meanwhile would leave this one starting from the wrong balance.
  const last = await latestCompleted(doc.accountId);
  if ((last?.statementDay ?? null) !== (doc.previousDay ?? null)) {
    throw new ConflictError("Another statement of this account was finished meanwhile: discard this one and start again");
  }
  const completedBy = actorValues(actor);
  const [row] = await getDb()
    .update(bankReconciliations)
    .set({ status: "completed", completedAt: new Date(), completedByUserId: completedBy.userId, completedByName: completedBy.name })
    .where(and(eq(bankReconciliations._id, doc._id), eq(bankReconciliations.status, "draft"), sameInstant(bankReconciliations.updatedAt, doc.updatedAt)))
    .returning();
  if (!row) throw new ConflictError("Someone else changed this statement meanwhile: reload it");
  const saved = bankReconciliationRecordOf(row, doc.cleared);
  const account = await accountName(doc.accountId);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "account",
    resourceId: doc.accountId,
    resourceName: account ? `${account.code} ${account.name}` : undefined,
    changes: {
      summary: `Reconciled ${account?.code ?? ""} ${account?.name ?? ""} to the statement of ${doc.statementDay}: ${doc.statementBalance} ${currency}, ${doc.cleared.length} lines ticked`.replace(/\s+/g, " "),
    },
  });
  return viewOf(saved, currency);
}

/** Throws away a draft and its ticks. */
export async function discardReconciliation(id: string, actor: AccountingActor): Promise<void> {
  assertCanReconcile(actor);
  const doc = await reconciliationOf(id);
  if (doc.status !== "draft") throw new ConflictError("A finished statement is undone, not discarded");
  // Its ticked lines go with it (ON DELETE CASCADE).
  await getDb().delete(bankReconciliations).where(and(eq(bankReconciliations._id, doc._id), eq(bankReconciliations.status, "draft")));
}

/** Opens the latest finished statement of its account again, as the draft (a tick found wrong after). */
export async function reopenReconciliation(id: string, actor: AccountingActor): Promise<ReconciliationView> {
  assertCanReconcile(actor);
  const doc = await reconciliationOf(id);
  if (doc.status !== "completed") throw new ConflictError("This statement is not finished");
  const last = await latestCompleted(doc.accountId);
  if (!last || last._id !== doc._id) throw new ConflictError("Only the latest finished statement can be undone");
  const { currency } = await accountingContext();
  let saved: BankReconciliationRecord | null;
  try {
    const [row] = await getDb()
      .update(bankReconciliations)
      .set({ status: "draft", completedAt: null, completedByUserId: null, completedByName: null })
      .where(and(eq(bankReconciliations._id, doc._id), eq(bankReconciliations.status, "completed")))
      .returning();
    saved = row ? bankReconciliationRecordOf(row, doc.cleared) : null;
  } catch (error) {
    if (isDuplicateKey(error)) throw new ConflictError("A statement of this account is being ticked: finish or discard it first");
    throw error;
  }
  if (!saved) throw new ConflictError("This statement changed meanwhile: reload it");
  const account = await accountName(doc.accountId);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "account",
    resourceId: doc.accountId,
    resourceName: account ? `${account.code} ${account.name}` : undefined,
    changes: { summary: `Undid the reconciliation of ${account?.code ?? ""} to the statement of ${doc.statementDay}`.replace(/\s+/g, " ") },
  });
  return viewOf(saved, currency);
}
