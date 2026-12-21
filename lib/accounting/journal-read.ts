import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, count, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { containsText } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { customers, journalLines, journals, ledgerAccounts, locations, suppliers } from "@/lib/pg/schema";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { parseDayRange, resolveDateFilter } from "@/lib/dates/date-filter";
import { toDayString } from "@/lib/dates/dashboard-period";
import { quantizeToCurrency } from "@/lib/intl/money";
import { signedBalance, type AccountType } from "@/lib/accounting/account-types";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { dayBetween, idOf, inIds } from "@/lib/accounting/books-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { findJournal, journalRecordsOf, type JournalRecord } from "@/lib/accounting/journal-record";
import type { JournalPartyType, JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { AccountingViewer } from "@/lib/accounting/accounting-actor";

/**
 * Reading journals for the screens: the journal list, one journal, and the
 * general ledger of an account with its running balance.
 *
 * Scope (BRIEF §6): a viewer limited to some branches sees the journals with
 * a line at one of them, and of those only the lines at their branches;
 * business-wide lines (no branch) stay with the unscoped.
 */

/**
 * The business days a list's `date` filter stands for: a picked range is its
 * days as typed; a named period ("this week") is counted on the business's
 * own calendar, not the server's.
 */
export function businessDaysOf(value: string | undefined, now: Date, timezone: string): { from: string; to: string } | null {
  const picked = parseDayRange(value);
  if (picked) return picked;
  // The wall clock where the business is, read as if it were UTC: named
  // periods (which count UTC days) then count the business's days.
  const [y, m, d] = businessDay(now, timezone).split("-").map(Number);
  const local = new Date(Date.UTC(y!, m! - 1, d!, now.getUTCHours(), now.getUTCMinutes()));
  const range = resolveDateFilter(value, local);
  return range ? { from: toDayString(range.from), to: toDayString(range.to) } : null;
}

const scopeIds = (scope: LocationScope) => (scope.locationIds === null ? null : scope.locationIds.map(idOf));

function lineVisible(scope: LocationScope, locationId: string | null | undefined): boolean {
  if (scope.locationIds === null) return true;
  return Boolean(locationId) && scope.locationIds.includes(String(locationId));
}

/**
 * The branch condition on a line: one branch asked for (none when it is
 * outside the viewer's), else the viewer's branches; undefined for no filter.
 */
function lineBranch(location: string | undefined, branches: string[] | null): SQL | undefined {
  if (location && isValidId(location)) {
    const wanted = idOf(location);
    return branches && !branches.includes(wanted) ? sql`false` : eq(journalLines.locationId, wanted);
  }
  return branches ? inIds(journalLines.locationId, branches) : undefined;
}

export interface JournalListQuery {
  page: number;
  limit: number;
  search?: string;
  source?: JournalSourceKind | "all";
  date?: string;
  location?: string;
  account?: string;
  /** A clicked column header. */
  sortBy?: "number" | "day";
  sortOrder?: "asc" | "desc";
}

export interface JournalRow {
  id: string;
  number: string;
  day: string;
  memo: string;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  amount: number;
  reversal: boolean;
  redirectedFrom: string | null;
}

export async function listJournals(
  query: JournalListQuery,
  viewer: AccountingViewer,
  now = new Date(),
): Promise<{ items: JournalRow[]; page: number; limit: number; total: number; totalPages: number }> {
  const db = getDb();
  const { timezone } = await accountingContext();
  const conditions: SQL[] = [];
  const branches = scopeIds(viewer.scope);
  // The branch and the account are matched on ONE line: a journal whose account X sits at
  // another branch is not "X at this branch", and a scoped viewer never learns of it.
  const line = [lineBranch(query.location, branches), query.account && isValidId(query.account) ? eq(journalLines.accountId, idOf(query.account)) : undefined].filter(
    (condition): condition is SQL => Boolean(condition),
  );
  if (line.length > 0) {
    conditions.push(sql`exists (select 1 from ${journalLines} where ${journalLines.journalId} = ${journals._id} and ${and(...line)})`);
  }
  if (query.source && query.source !== "all") conditions.push(eq(journals.sourceKind, query.source));
  const days = businessDaysOf(query.date, now, timezone);
  if (days) conditions.push(dayBetween(journals.day, days.from, days.to)!);
  const search = query.search?.trim();
  if (search) conditions.push(or(containsText(journals.number, search), containsText(journals.sourceRef, search), containsText(journals.memo, search))!);
  const where = and(...conditions);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(journals)
      .where(where)
      .orderBy(...listOrder(query, { number: naturalSortKey(journals.number), day: journals.day }, [desc(journals.day), desc(journals._id)]))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ total: count() }).from(journals).where(where),
  ]);
  const records = branches ? await journalRecordsOf(rows) : null;
  return {
    items: rows.map((row, index) => ({
      id: row._id,
      number: row.number,
      day: row.day,
      memo: row.memo ?? "",
      source: { kind: row.sourceKind, id: row.sourceId ?? null, ref: row.sourceRef ?? null },
      amount: records ? visibleAmount(records[index]!, viewer.scope) : Number(row.amount),
      reversal: Boolean(row.reversalOf),
      redirectedFrom: row.redirectedFrom ?? null,
    })),
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}

/** A scoped viewer's share of a journal: the debits of the lines they may see. */
function visibleAmount(journal: Pick<JournalRecord, "lines">, scope: LocationScope): number {
  return journal.lines.filter((line) => lineVisible(scope, line.locationId)).reduce((sum, line) => sum + line.debit, 0);
}

export interface JournalLineView {
  id: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  systemKey: SystemAccountKey | null;
  debit: number;
  credit: number;
  memo: string;
  location: { id: string; name: string } | null;
  party: { type: JournalPartyType; id: string; name: string } | null;
}

export interface JournalDetail {
  id: string;
  number: string;
  date: string;
  day: string;
  originalDay: string | null;
  redirectedFrom: string | null;
  currency: string;
  amount: number;
  memo: string;
  key: string;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  location: { id: string; name: string } | null;
  postedBy: { name: string | null };
  createdAt: string;
  lines: JournalLineView[];
  /** Lines at branches the viewer does not see. */
  hiddenLines: number;
  reversalOf: { id: string; number: string } | null;
  reversedBy: { id: string; number: string } | null;
}

async function namesOf(ids: string[], kind: "location" | "customer" | "supplier"): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const table = kind === "location" ? locations : kind === "customer" ? customers : suppliers;
  const rows = await getDb().select({ _id: table._id, name: table.name }).from(table).where(inArray(table._id, ids));
  return new Map(rows.map((row) => [row._id, row.name]));
}

export async function getJournal(id: string, viewer: AccountingViewer): Promise<JournalDetail> {
  if (!isValidId(id)) throw new NotFoundError("Journal");
  const journal = await findJournal(eq(journals._id, idOf(id)));
  if (!journal) throw new NotFoundError("Journal");
  const visible = journal.lines.filter((line) => lineVisible(viewer.scope, line.locationId));
  if (visible.length === 0) throw new NotFoundError("Journal");

  const accountIds = [...new Set(visible.map((line) => line.accountId))];
  const locationIds = [...new Set([journal.locationId, ...visible.map((line) => line.locationId)].filter((value): value is string => Boolean(value)))];
  const partyIds = (type: JournalPartyType) => [...new Set(visible.filter((line) => line.partyType === type && line.partyId).map((line) => line.partyId!))];
  const db = getDb();
  const [accounts, locationNames, customerNames, supplierNames, reversalOf, reversedBy] = await Promise.all([
    db.select().from(ledgerAccounts).where(inArray(ledgerAccounts._id, accountIds)),
    namesOf(locationIds, "location"),
    namesOf(partyIds("customer"), "customer"),
    namesOf(partyIds("supplier"), "supplier"),
    journal.reversalOf
      ? db.select({ _id: journals._id, number: journals.number }).from(journals).where(eq(journals._id, journal.reversalOf)).limit(1).then((rows) => rows[0] ?? null)
      : null,
    db.select({ _id: journals._id, number: journals.number }).from(journals).where(eq(journals.reversalOf, journal._id)).limit(1).then((rows) => rows[0] ?? null),
  ]);
  const accountById = new Map(accounts.map((account) => [account._id, account]));
  return {
    id: journal._id,
    number: journal.number,
    date: new Date(journal.date).toISOString(),
    day: journal.day,
    originalDay: journal.originalDay ?? null,
    redirectedFrom: journal.redirectedFrom ?? null,
    currency: journal.currency,
    amount: viewer.scope.locationIds === null ? journal.amount : visibleAmount(journal, viewer.scope),
    memo: journal.memo ?? "",
    key: journal.key,
    source: journal.source,
    location: journal.locationId ? { id: journal.locationId, name: locationNames.get(journal.locationId) ?? "" } : null,
    postedBy: { name: journal.postedBy?.name ?? null },
    createdAt: new Date(journal.createdAt).toISOString(),
    lines: visible.map((line) => {
      const account = accountById.get(line.accountId);
      const party =
        line.partyType && line.partyId
          ? {
              type: line.partyType,
              id: line.partyId,
              name: (line.partyType === "customer" ? customerNames : supplierNames).get(line.partyId) ?? "",
            }
          : null;
      return {
        id: line._id,
        accountId: line.accountId,
        accountCode: line.accountCode,
        accountName: account?.name ?? "",
        accountType: (account?.type ?? "asset") as AccountType,
        systemKey: line.systemKey ?? null,
        debit: line.debit,
        credit: line.credit,
        memo: line.memo ?? "",
        location: line.locationId ? { id: line.locationId, name: locationNames.get(line.locationId) ?? "" } : null,
        party,
      };
    }),
    hiddenLines: journal.lines.length - visible.length,
    reversalOf: reversalOf ? { id: reversalOf._id, number: reversalOf.number } : null,
    reversedBy: reversedBy ? { id: reversedBy._id, number: reversedBy.number } : null,
  };
}

// ---------------------------------------------------------------------------
// The general ledger
// ---------------------------------------------------------------------------

export interface LedgerQuery {
  account: string;
  /** Business days, inclusive. */
  from?: string;
  to?: string;
  location?: string;
  page: number;
  limit: number;
}

export interface LedgerRow {
  journalId: string;
  number: string;
  day: string;
  memo: string;
  lineMemo: string;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  partyType: JournalPartyType | null;
  partyId: string | null;
  locationId: string | null;
  debit: number;
  credit: number;
  /** The account's balance after this line, signed by its type. */
  balance: number;
}

export interface GeneralLedger {
  account: { id: string; code: string; name: string; type: AccountType; systemKey: SystemAccountKey | null };
  currency: string;
  from: string | null;
  to: string | null;
  opening: number;
  closing: number;
  totals: { debit: number; credit: number };
  rows: LedgerRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/**
 * One account's lines in a period, oldest first, with the balance carried
 * from before the period and after each line (signed by the account's type).
 */
export async function generalLedger(query: LedgerQuery, viewer: AccountingViewer): Promise<GeneralLedger> {
  if (!isValidId(query.account)) throw new NotFoundError("Account");
  const db = getDb();
  const [account] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(query.account))).limit(1);
  if (!account) throw new NotFoundError("Account");
  const { currency } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const sign = (debit: number, credit: number) => signedBalance(account.type, debit, credit);

  // The account (and branch) on one line, so the account's index serves it.
  const onLine = and(eq(journalLines.accountId, account._id), lineBranch(query.location, scopeIds(viewer.scope)));
  const from = query.from && isDay(query.from) ? query.from : null;
  const to = query.to && isDay(query.to) ? query.to : null;
  const inPeriod = and(onLine, dayBetween(journalLines.day, from, to));
  const sum = async (where: SQL | undefined) => {
    const [row] = await db
      .select({ debit: sql<string | null>`sum(${journalLines.debit})`, credit: sql<string | null>`sum(${journalLines.credit})`, count: count() })
      .from(journalLines)
      .where(where);
    return { debit: row?.debit ? parseNumeric(row.debit) : 0, credit: row?.credit ? parseNumeric(row.credit) : 0, count: row?.count ?? 0 };
  };

  const before = from ? await sum(and(onLine, sql`${journalLines.day} < ${from}`)) : { debit: 0, credit: 0, count: 0 };
  const period = await sum(inPeriod);
  const opening = q(sign(before.debit, before.credit));
  const skip = (query.page - 1) * query.limit;
  // Two lines of one journal on this account tie on (day, journal): the line's place breaks it,
  // so the running balance ahead of a page and the page itself agree.
  const order = [asc(journalLines.day), asc(journalLines.journalId), asc(journalLines.position)];
  let ahead = { debit: 0, credit: 0 };
  if (skip > 0) {
    const first = db
      .select({ debit: journalLines.debit, credit: journalLines.credit })
      .from(journalLines)
      .where(inPeriod)
      .orderBy(...order)
      .limit(skip)
      .as("ahead");
    const [row] = await db
      .select({ debit: sql<string | null>`sum(${first.debit})`, credit: sql<string | null>`sum(${first.credit})` })
      .from(first);
    ahead = { debit: row?.debit ? parseNumeric(row.debit) : 0, credit: row?.credit ? parseNumeric(row.credit) : 0 };
  }
  const lines = await db
    .select({
      line: journalLines,
      number: journals.number,
      memo: journals.memo,
      sourceKind: journals.sourceKind,
      sourceId: journals.sourceId,
      sourceRef: journals.sourceRef,
    })
    .from(journalLines)
    .innerJoin(journals, eq(journals._id, journalLines.journalId))
    .where(inPeriod)
    .orderBy(...order)
    .offset(skip)
    .limit(query.limit);
  let running = opening + sign(ahead.debit, ahead.credit);
  const rows: LedgerRow[] = lines.map((row) => {
    const debit = Number(row.line.debit);
    const credit = Number(row.line.credit);
    running += sign(debit, credit);
    return {
      journalId: row.line.journalId,
      number: row.number,
      day: row.line.day,
      memo: row.memo ?? "",
      lineMemo: row.line.memo ?? "",
      source: { kind: row.sourceKind, id: row.sourceId ?? null, ref: row.sourceRef ?? null },
      partyType: row.line.partyType ?? null,
      partyId: row.line.partyId ?? null,
      locationId: row.line.locationId ?? null,
      debit,
      credit,
      balance: q(running),
    };
  });
  return {
    account: {
      id: account._id,
      code: account.code,
      name: account.name,
      type: account.type,
      systemKey: account.systemKey ?? null,
    },
    currency,
    from,
    to,
    opening,
    closing: q(opening + sign(period.debit, period.credit)),
    totals: { debit: q(period.debit), credit: q(period.credit) },
    rows,
    page: query.page,
    limit: query.limit,
    total: period.count,
    totalPages: Math.max(1, Math.ceil(period.count / query.limit)),
  };
}

/** "2026-10-01" … the first day of the month a day is in, for a ledger's default period. */
export function monthStartOf(day: string): string {
  return `${day.slice(0, 7)}-01`;
}
