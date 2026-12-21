import "server-only";
import { isValidId } from "@/lib/ids";

import { createHash } from "node:crypto";
import { count, eq, inArray } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { auditCreate } from "@/lib/audit";
import { canAccessLocation } from "@/lib/access/scope";
import { newId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { customers, journals, ledgerAccounts, locations, suppliers } from "@/lib/pg/schema";
import { idOf, idsOf } from "@/lib/accounting/books-db";
import { findJournal, type JournalRecord } from "@/lib/accounting/journal-record";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { dayStart, isDay } from "@/lib/dates/business-time";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { InactiveAccountError, UnknownAccountError } from "@/lib/accounting/accounts";
import { assertOwnCash } from "@/lib/accounting/money-accounts";
import { getClosedThrough, postJournal, reverseJournal } from "@/lib/accounting/journal";
import { ClosedPeriodError, JournalLineError, JournalUnbalancedError, lineTotals, normalizeLines } from "@/lib/accounting/journal-lines";
import { manualJournal } from "@/lib/accounting/postings";
import type { JournalPartyType } from "@/lib/accounting/journal-sources";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { MAX_MANUAL_LINES } from "@/lib/accounting/accounting-schemas";

/**
 * A journal typed by hand (`accounting.journal`): the lines must balance,
 * every account must be active, the day must be in an open period (a hand
 * entry is refused rather than moved, so nobody files it under a date they
 * did not type), and a viewer limited to some branches may only post lines
 * at those branches, each naming one. Idempotent on the caller's key.
 *
 * Only a manual journal is reversed by hand; an automatic one is corrected by
 * its document (a return, a void) or by the reconcile.
 *
 * The accounts whose figures ARE their documents (what customers owe and
 * hold, what suppliers are owed, stock, goods received not billed) take no
 * hand entry: their statements, aging and the stock valuation would stop
 * agreeing with them. A correction goes through the document.
 */

export const SUB_LEDGER_KEYS: ReadonlySet<SystemAccountKey> = new Set<SystemAccountKey>([
  "accounts_receivable",
  "accounts_payable",
  "goods_received_not_billed",
  "inventory",
  "gift_card_liability",
  "loyalty_liability",
  "store_credit_payable",
  "customer_advances",
  "supplier_advances",
]);

export interface ManualJournalLineInput {
  accountId: string;
  debit?: number;
  credit?: number;
  memo?: string | null;
  locationId?: string | null;
  partyType?: JournalPartyType | null;
  partyId?: string | null;
}

export interface ManualJournalInput {
  /** The business day it belongs to, "YYYY-MM-DD". */
  day: string;
  memo?: string | null;
  lines: ManualJournalLineInput[];
  /** `<userId>:<Idempotency-Key>`: the same request posts once. */
  requestKey?: string;
}

function lineProblem(index: number, message: string): never {
  throw new ValidationError({ [`lines.${index}`]: [message] });
}

const CLOSED_DAY = "That date is in a closed period: choose a later date, or reopen the period first";

export async function createManualJournal(input: ManualJournalInput, actor: AccountingActor): Promise<JournalRecord> {
  const db = getDb();
  const ctx = await accountingContext();
  if (!isDay(input.day)) throw new ValidationError({ day: ["Choose a date"] });
  const memo = String(input.memo ?? "").trim().slice(0, 500);
  if (!memo) throw new ValidationError({ memo: ["Say what the journal is for"] });
  if (!Array.isArray(input.lines) || input.lines.length < 2) throw new ValidationError({ lines: ["A journal needs at least two lines"] });
  if (input.lines.length > MAX_MANUAL_LINES) throw new ValidationError({ lines: [`At most ${MAX_MANUAL_LINES} lines`] });

  const date = dayStart(input.day, ctx.timezone);
  // The closes as the database has them, not this process's copy (G2); the post checks again.
  const closedThrough = await getClosedThrough({ fresh: true });
  if (closedThrough && date.getTime() <= closedThrough.getTime()) {
    throw new ValidationError({ day: [CLOSED_DAY] });
  }

  const locationIds = new Set<string>();
  input.lines.forEach((line, index) => {
    if (!isValidId(String(line.accountId ?? ""))) lineProblem(index, "Choose an account");
    if (line.locationId) {
      if (!isValidId(line.locationId)) lineProblem(index, "Choose a branch");
      if (!canAccessLocation(actor.scope, line.locationId)) lineProblem(index, "You cannot post at that branch");
      locationIds.add(line.locationId);
    } else if (actor.scope.locationIds !== null) {
      lineProblem(index, "Choose the branch this line is for");
    }
    if (line.partyId && (!isValidId(line.partyId) || !line.partyType)) lineProblem(index, "Choose the customer or supplier");
  });
  if (locationIds.size > 0) {
    const ids = [...locationIds].map(idOf);
    const [{ found }] = await db.select({ found: count() }).from(locations).where(inArray(locations._id, ids));
    if (found !== new Set(ids).size) throw new ValidationError({ lines: ["A chosen branch no longer exists"] });
  }
  const accounts = await db
    .select({ _id: ledgerAccounts._id, systemKey: ledgerAccounts.systemKey, code: ledgerAccounts.code, subtype: ledgerAccounts.subtype })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts._id, idsOf(input.lines.map((line) => line.accountId))));
  const keyOf = new Map(accounts.map((account) => [account._id, account]));
  input.lines.forEach((line, index) => {
    const account = keyOf.get(idOf(line.accountId));
    if (account?.systemKey && SUB_LEDGER_KEYS.has(account.systemKey)) {
      lineProblem(index, `Account ${account.code} follows its documents (sales, purchases, stock): correct it there, not by hand`);
    }
  });
  // A branch-limited person draws only on their branches' cash, as on every money document (Q1).
  await assertOwnCash(accounts, actor.scope);
  for (const [type, table] of [["customer", customers], ["supplier", suppliers]] as const) {
    const ids = idsOf(input.lines.filter((line) => line.partyId && line.partyType === type).map((line) => line.partyId));
    if (ids.length === 0) continue;
    const [{ found }] = await db.select({ found: count() }).from(table).where(inArray(table._id, ids));
    if (found !== ids.length) throw new ValidationError({ lines: [`A chosen ${type} no longer exists`] });
  }

  const lines = input.lines.map((line) => ({
    account: { accountId: String(line.accountId) },
    debit: Number(line.debit ?? 0),
    credit: Number(line.credit ?? 0),
    memo: line.memo ?? undefined,
    locationId: line.locationId ?? null,
    partyType: line.partyId ? (line.partyType ?? null) : null,
    partyId: line.partyId ?? null,
  }));
  try {
    const normalized = normalizeLines(lines, ctx.currency);
    if (normalized.length < 2) throw new ValidationError({ lines: ["Enter an amount on at least two lines"] });
    const totals = lineTotals(normalized);
    if (Math.round(totals.debit * 1e6) !== Math.round(totals.credit * 1e6)) {
      throw new ValidationError({ lines: [`The debits (${totals.debit}) and the credits (${totals.credit}) must be equal`] });
    }
  } catch (error) {
    if (error instanceof JournalLineError) lineProblem(error.index, "A line is a debit or a credit, not both");
    throw error;
  }

  const id = input.requestKey
    ? createHash("sha256").update(input.requestKey).digest("hex").slice(0, 24)
    : newId();
  const draft = manualJournal({
    id,
    date,
    memo,
    lines,
    locationId: locationIds.size === 1 ? [...locationIds][0]! : null,
  });
  let result;
  try {
    result = await postJournal(
      { ...draft, postedBy: { userId: actor.userId, name: actor.name } },
      // A month closed since the check above refuses it too: a hand entry is never moved.
      { requireActiveAccounts: true, refuseClosedPeriod: true, context: ctx },
    );
  } catch (error) {
    if (error instanceof ClosedPeriodError) throw new ValidationError({ day: [CLOSED_DAY] });
    if (error instanceof UnknownAccountError) throw new ValidationError({ lines: ["A chosen account no longer exists"] });
    if (error instanceof InactiveAccountError) throw new ValidationError({ lines: [`Account ${error.accountCode} is deactivated`] });
    if (error instanceof JournalUnbalancedError) throw new ValidationError({ lines: ["The debits and the credits must be equal"] });
    throw error;
  }
  if (result.status === "empty") throw new ValidationError({ lines: ["Enter the amounts"] });
  if (result.status === "posted") {
    await auditCreate(actor.audit, "journal", result.journal._id, { kind: "manual", amount: result.journal.amount, day: result.journal.day, memo }, result.journal.number);
  }
  return result.journal;
}

/** Reverses a manual journal (dated with it, so it cancels in its own period, or the open one if closed). */
export async function reverseManualJournal(id: string, actor: AccountingActor, { memo }: { memo?: string | null } = {}): Promise<JournalRecord> {
  if (!isValidId(id)) throw new NotFoundError("Journal");
  const journal = await findJournal(eq(journals._id, idOf(id)));
  if (!journal) throw new NotFoundError("Journal");
  for (const line of journal.lines) {
    if (line.locationId ? !canAccessLocation(actor.scope, line.locationId) : actor.scope.locationIds !== null) {
      throw new NotFoundError("Journal");
    }
  }
  if (journal.source.kind !== "manual") {
    throw new ConflictError("Only a journal typed by hand is reversed here: this one follows its document");
  }
  if (journal.reversalOf) throw new ConflictError("This journal is itself a reversal");
  // The reversal moves the same cash back: only someone who may draw on it reverses it.
  const accounts = await getDb()
    .select({ _id: ledgerAccounts._id, code: ledgerAccounts.code, subtype: ledgerAccounts.subtype })
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts._id, [...new Set(journal.lines.map((line) => line.accountId))]));
  await assertOwnCash(accounts, actor.scope);
  const result = await reverseJournal(journal._id, {
    memo: String(memo ?? "").trim().slice(0, 500) || `Reversal of ${journal.number}`,
    postedBy: { userId: actor.userId, name: actor.name },
  });
  if (result.status === "empty") throw new ConflictError("Nothing to reverse");
  if (result.status === "posted") {
    await auditCreate(actor.audit, "journal", result.journal._id, { kind: "reversal", of: journal.number, amount: result.journal.amount }, result.journal.number);
  }
  return result.journal;
}
