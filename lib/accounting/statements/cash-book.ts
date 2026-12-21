import "server-only";

import { asc, eq, inArray, or, sql } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { quantizeToCurrency } from "@/lib/intl/money";
import { addDays } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { journalLines, ledgerAccounts } from "@/lib/pg/schema";
import { accountTotals } from "@/lib/accounting/trial-balance";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { branchCondition } from "@/lib/reports/report-context";
import { branchFilter, statementContext, toStatementAccount } from "@/lib/accounting/statements/statement-context";

/**
 * The cash book (PLAN §4.7): every account money is kept in (subtype cash
 * or bank: the system cash on hand and bank, a branch's own cash, a second
 * bank; and the system cash in transit, a till's cash taken out until it
 * is banked or spent), each with its balance brought forward, what came in
 * (debits), what went out (credits) and the balance carried forward. One
 * account opens as its book: each line, what it was for (the other
 * accounts of its journal) and the running balance.
 *
 * Read from journal lines only, like every statement.
 */

/** Subtypes that hold money; `cash_in_transit` is added by key. */
export const CASH_BOOK_SUBTYPES = ["cash", "bank"] as const;
const IN_TRANSIT: SystemAccountKey = "cash_in_transit";

export interface CashBookAccount {
  accountId: string;
  code: string;
  name: string;
  subtype: string;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
  opening: number;
  receipts: number;
  payments: number;
  closing: number;
}

export interface CashBookContra {
  accountId: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
}

export interface CashBookEntry {
  journalId: string;
  lineId: string;
  number: string;
  day: string;
  memo: string;
  lineMemo: string;
  source: { kind: JournalSourceKind; id: string | null; ref: string | null };
  locationId: string | null;
  /** What the money was for: the journal's other accounts (as far as the viewer sees them). */
  contra: CashBookContra[];
  receipt: number;
  payment: number;
  /** The account's balance after this line. */
  balance: number;
}

export interface CashBookDetail {
  account: CashBookAccount;
  entries: CashBookEntry[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface CashBook {
  currency: string;
  from: string;
  to: string;
  locationId: string | null;
  partial: boolean;
  accounts: CashBookAccount[];
  totals: { opening: number; receipts: number; payments: number; closing: number };
  /** One account's lines, when one was asked for. */
  detail: CashBookDetail | null;
}

export interface CashBookQuery {
  from: string;
  to: string;
  locationId?: string | null;
  /** Open one account's book. */
  accountId?: string | null;
  page?: number;
  limit?: number;
}

/** A money account as the cash book lists it (the lean Mongo shape: `_id` its id). */
export type CashBookAccountRow = typeof ledgerAccounts.$inferSelect;

export async function cashBookAccounts(): Promise<CashBookAccountRow[]> {
  return getDb()
    .select()
    .from(ledgerAccounts)
    .where(or(inArray(ledgerAccounts.subtype, [...CASH_BOOK_SUBTYPES]), eq(ledgerAccounts.systemKey, IN_TRANSIT)))
    .orderBy(asc(sql`${ledgerAccounts.code} collate "C"`));
}

export async function cashBook(scope: LocationScope, query: CashBookQuery): Promise<CashBook> {
  const { currency } = await statementContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const locationId = branchFilter(query.locationId);
  const accounts = await cashBookAccounts();
  const ids = accounts.map((account) => String(account._id));
  const [before, during] = ids.length
    ? await Promise.all([
        accountTotals(scope, { asOf: addDays(query.from, -1), locationId, accountIds: ids }),
        accountTotals(scope, { from: query.from, asOf: query.to, locationId, accountIds: ids }),
      ])
    : [[], []];
  const sumOf = (rows: typeof before, id: string) => {
    const row = rows.filter((entry) => entry.accountId === id);
    return { debit: row.reduce((sum, entry) => sum + entry.debit, 0), credit: row.reduce((sum, entry) => sum + entry.credit, 0) };
  };
  const rows: CashBookAccount[] = accounts
    .map((account) => {
      const opening = sumOf(before, String(account._id));
      const period = sumOf(during, String(account._id));
      const info = toStatementAccount(account);
      return {
        accountId: info.id,
        code: info.code,
        name: info.name,
        subtype: info.subtype,
        systemKey: info.systemKey,
        isActive: info.isActive,
        opening: q(opening.debit - opening.credit),
        receipts: q(period.debit),
        payments: q(period.credit),
        closing: q(opening.debit - opening.credit + period.debit - period.credit),
      };
    })
    // An inactive account with nothing on it, or the transit account never used, is noise.
    .filter((row) => (row.isActive && row.systemKey !== IN_TRANSIT) || row.opening !== 0 || row.receipts !== 0 || row.payments !== 0);
  const totals = {
    opening: q(rows.reduce((sum, row) => sum + row.opening, 0)),
    receipts: q(rows.reduce((sum, row) => sum + row.receipts, 0)),
    payments: q(rows.reduce((sum, row) => sum + row.payments, 0)),
    closing: q(rows.reduce((sum, row) => sum + row.closing, 0)),
  };
  const selected = query.accountId ? rows.find((row) => row.accountId === query.accountId) ?? null : null;
  return {
    currency,
    from: query.from,
    to: query.to,
    locationId,
    partial: scope.locationIds !== null || Boolean(locationId),
    accounts: rows,
    totals,
    detail: selected
      ? await cashBookEntries(scope, selected, {
          from: query.from,
          to: query.to,
          locationId,
          page: Math.max(1, query.page ?? 1),
          limit: Math.min(Math.max(1, query.limit ?? 100), 20_000),
          currency,
        })
      : null,
  };
}

type EntryRow = {
  journal_id: string;
  number: string;
  day: string;
  memo: string | null;
  source_kind: JournalSourceKind;
  source_id: string | null;
  source_ref: string | null;
  line_id: string;
  line_memo: string | null;
  location_id: string | null;
  debit: string;
  credit: string;
};

async function cashBookEntries(
  scope: LocationScope,
  account: CashBookAccount,
  query: { from: string; to: string; locationId: string | null; page: number; limit: number; currency: string },
): Promise<CashBookDetail> {
  const q = (value: number) => quantizeToCurrency(value, query.currency);
  const branches = scope.locationIds;
  // The account's lines in the period, at the branch asked for (or the viewer's branches): one book line each.
  const lines = sql`
    from journal_lines join journals on journals.id = journal_lines.journal_id
    where journal_lines.account_id = ${account.accountId} and journal_lines.day >= ${query.from} and journal_lines.day <= ${query.to}
      and ${branchCondition(scope, query.locationId, journalLines.locationId) ?? sql`true`}`;
  // Mongo's order: day, journal id, then the line's own id (ids compare as bytes, hence "C").
  const inOrder = sql`order by journal_lines.day, journals.id collate "C", journal_lines.id collate "C"`;
  const db = getDb();
  const [{ rows: counted }, { rows: aheadRows }, { rows }] = await Promise.all([
    db.execute<{ n: string }>(sql`select count(*) as n ${lines}`),
    query.page > 1
      ? db.execute<{ debit: string | null; credit: string | null }>(sql`
          select sum(debit) as debit, sum(credit) as credit from (
            select journal_lines.debit, journal_lines.credit ${lines} ${inOrder} limit ${(query.page - 1) * query.limit}
          ) ahead`)
      : Promise.resolve({ rows: [] as Array<{ debit: string | null; credit: string | null }> }),
    db.execute<EntryRow>(sql`
      select journals.id as journal_id, journals.number, to_char(journals.day, 'YYYY-MM-DD') as day, journals.memo,
        journals.source_kind, journals.source_id, journals.source_ref,
        journal_lines.id as line_id, journal_lines.memo as line_memo, journal_lines.location_id, journal_lines.debit, journal_lines.credit
      ${lines} ${inOrder}
      offset ${(query.page - 1) * query.limit} limit ${query.limit}`),
  ]);
  const total = Number(counted[0]?.n ?? 0);
  const ahead = { debit: Number(aheadRows[0]?.debit ?? 0), credit: Number(aheadRows[0]?.credit ?? 0) };

  // Every line of the page's journals: what the money was for.
  const journalIds = [...new Set(rows.map((row) => row.journal_id))];
  const allLines = journalIds.length
    ? await db
        .select({ journalId: journalLines.journalId, accountId: journalLines.accountId, accountCode: journalLines.accountCode, locationId: journalLines.locationId })
        .from(journalLines)
        .where(inArray(journalLines.journalId, journalIds))
        .orderBy(asc(journalLines.position))
    : [];
  const linesOf = new Map<string, typeof allLines>();
  for (const line of allLines) linesOf.set(line.journalId, [...(linesOf.get(line.journalId) ?? []), line]);
  const contraIds = [...new Set(allLines.map((line) => line.accountId))];
  const names = new Map(
    (contraIds.length
      ? await db
          .select({ _id: ledgerAccounts._id, code: ledgerAccounts.code, name: ledgerAccounts.name, systemKey: ledgerAccounts.systemKey })
          .from(ledgerAccounts)
          .where(inArray(ledgerAccounts._id, contraIds))
      : []
    ).map((row) => [row._id, row]),
  );
  const visible = (locationId: string | null | undefined) => branches === null || (Boolean(locationId) && branches.includes(locationId!));

  let running = account.opening + ahead.debit - ahead.credit;
  const entries: CashBookEntry[] = rows.map((row) => {
    const debit = Number(row.debit);
    const credit = Number(row.credit);
    running += debit - credit;
    const contra = new Map<string, CashBookContra>();
    for (const other of linesOf.get(row.journal_id) ?? []) {
      const id = other.accountId;
      if (id === account.accountId || !visible(other.locationId)) continue;
      const known = names.get(id);
      contra.set(id, {
        accountId: id,
        code: known?.code ?? other.accountCode,
        name: known?.name ?? other.accountCode,
        systemKey: (known?.systemKey as SystemAccountKey | null | undefined) ?? null,
      });
    }
    // The inter-branch lines say only "for another branch": named when nothing else the viewer may see is.
    const named = [...contra.values()];
    const against = named.some((entry) => entry.systemKey !== "inter_branch") ? named.filter((entry) => entry.systemKey !== "inter_branch") : named;
    return {
      journalId: row.journal_id,
      lineId: row.line_id,
      number: row.number,
      day: row.day,
      memo: row.memo ?? "",
      lineMemo: row.line_memo ?? "",
      source: { kind: row.source_kind, id: row.source_id ?? null, ref: row.source_ref ?? null },
      locationId: row.location_id ?? null,
      contra: against,
      receipt: q(debit),
      payment: q(credit),
      balance: q(running),
    };
  });
  return {
    account,
    entries,
    page: query.page,
    limit: query.limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
  };
}
