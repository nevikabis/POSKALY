import "server-only";

import { and, inArray, sql, type SQL } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { journalLines, ledgerAccounts } from "@/lib/pg/schema";
import { signedBalance, type AccountType } from "@/lib/accounting/account-types";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { systemAccounts } from "@/lib/accounting/accounts";
import { dayBetween, idOf, idsOf, inIds } from "@/lib/accounting/books-db";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The balance readers: the trial balance, and any account's balance by
 * branch, for a period or as of a day (PLAN §4.7). G2's statements and G3's
 * reports read through these rather than aggregating journals themselves.
 *
 * Days are business days ("2026-10-12", a journal's `day`, which each of its
 * lines carries), inclusive. Scope is required (BRIEF §6): an account limited
 * to some branches sees only the lines of those branches, and never the
 * business-wide lines that carry no branch. Pass `ALL_BRANCHES` for the whole
 * business (reconcile, tests, the period close).
 *
 * `balanced` proves less than it looks: every journal is refused unless it
 * balances, so the whole always does by construction. What it catches is a
 * journal that did not come through `postJournal` (a row written by hand, a
 * half-restored dump). The per-account rows are the part worth reading: an
 * account holding a figure nobody expects is how a wrong rule shows itself.
 */

export const ALL_BRANCHES: LocationScope = { locationIds: null, registerIds: null };

export interface BalanceQuery {
  /** First business day counted (inclusive); none = from the beginning. */
  from?: string | null;
  /** Last business day counted (inclusive); none = everything posted. */
  asOf?: string | null;
  /** One branch only (within the scope). */
  locationId?: string | null;
}

export interface AccountTotals {
  accountId: string;
  locationId: string | null;
  /** The business month ("2026-09"), when asked by month. */
  month?: string;
  debit: number;
  credit: number;
}

export interface AccountTotalsQuery extends BalanceQuery {
  accountIds?: string[];
  byLocation?: boolean;
  /** A row per account and business month (the journal day's month). */
  byMonth?: boolean;
  /**
   * Only the journals with a line on one of these accounts, every line of
   * them counted (the cash flow sets the opening balances apart this way).
   */
  journalsTouching?: string[];
}

/**
 * The lines a query counts: by day, by the viewer's branches (or one branch
 * within them), by account. The branch and the account are tested on the
 * same line.
 */
function lineConditions(scope: LocationScope, query: BalanceQuery, accountIds?: string[]): SQL[] {
  const conditions: SQL[] = [];
  const days = dayBetween(journalLines.day, query.from, query.asOf);
  if (days) conditions.push(days);
  if (query.locationId) {
    const outside = scope.locationIds !== null && !scope.locationIds.includes(String(query.locationId));
    conditions.push(outside ? sql`false` : sql`${journalLines.locationId} = ${idOf(query.locationId)}`);
  } else if (scope.locationIds !== null) {
    conditions.push(inIds(journalLines.locationId, scope.locationIds.map(idOf)));
  }
  if (accountIds) conditions.push(inIds(journalLines.accountId, idsOf(accountIds)));
  return conditions;
}

/** Σ debit and Σ credit per account (and per branch, per month when asked), rounded to the currency. */
export async function accountTotals(scope: LocationScope, query: AccountTotalsQuery = {}): Promise<AccountTotals[]> {
  const { currency } = await accountingContext();
  const conditions = lineConditions(scope, query, query.accountIds);
  if (query.journalsTouching) {
    const touching = idsOf(query.journalsTouching);
    conditions.push(
      touching.length === 0
        ? sql`false`
        : sql`exists (select 1 from journal_lines as touching where touching.journal_id = ${journalLines.journalId} and touching.account_id in (${sql.join(
            touching.map((id) => sql`${id}`),
            sql`, `,
          )}))`,
    );
  }
  const month = sql<string>`to_char(${journalLines.day}::date, 'YYYY-MM')`;
  const rows = await getDb()
    .select({
      accountId: journalLines.accountId,
      locationId: query.byLocation ? journalLines.locationId : sql<string | null>`null::varchar`,
      month: query.byMonth ? month : sql<string | null>`null::text`,
      debit: sql<string>`sum(${journalLines.debit})`,
      credit: sql<string>`sum(${journalLines.credit})`,
    })
    .from(journalLines)
    .where(and(...conditions))
    .groupBy(...[journalLines.accountId, ...(query.byLocation ? [journalLines.locationId] : []), ...(query.byMonth ? [month] : [])]);
  return rows.map((row) => ({
    accountId: row.accountId,
    locationId: row.locationId ?? null,
    ...(row.month ? { month: row.month } : {}),
    debit: quantizeToCurrency(parseNumeric(row.debit), currency),
    credit: quantizeToCurrency(parseNumeric(row.credit), currency),
  }));
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
  locationId: string | null;
  debit: number;
  credit: number;
  /** Signed by the account's type: positive is its normal side. */
  balance: number;
}

export interface TrialBalance {
  currency: string;
  query: BalanceQuery;
  rows: TrialBalanceRow[];
  totals: { debit: number; credit: number };
  balanced: boolean;
}

/**
 * Every account's totals for the query, by code (and by branch when asked).
 * Accounts with no lines are left out.
 */
export async function trialBalance(
  scope: LocationScope,
  query: BalanceQuery & { byLocation?: boolean } = {},
): Promise<TrialBalance> {
  const { currency } = await accountingContext();
  const totals = await accountTotals(scope, query);
  const ids = [...new Set(totals.map((row) => row.accountId))];
  const accounts = ids.length ? await getDb().select().from(ledgerAccounts).where(inArray(ledgerAccounts._id, ids)) : [];
  const byId = new Map(accounts.map((account) => [account._id, account]));
  const rows: TrialBalanceRow[] = totals
    .map((row) => {
      const account = byId.get(row.accountId);
      const type = (account?.type ?? "asset") as AccountType;
      return {
        accountId: row.accountId,
        code: account?.code ?? "?",
        name: account?.name ?? "?",
        type,
        subtype: account?.subtype ?? "",
        systemKey: account?.systemKey ?? null,
        isActive: account?.isActive !== false,
        locationId: row.locationId,
        debit: row.debit,
        credit: row.credit,
        balance: quantizeToCurrency(signedBalance(type, row.debit, row.credit), currency),
      };
    })
    .filter((row) => row.debit !== 0 || row.credit !== 0)
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }) || String(a.locationId).localeCompare(String(b.locationId)));
  const debit = quantizeToCurrency(rows.reduce((sum, row) => sum + row.debit, 0), currency);
  const credit = quantizeToCurrency(rows.reduce((sum, row) => sum + row.credit, 0), currency);
  return {
    currency,
    query,
    rows,
    totals: { debit, credit },
    balanced: Math.abs(debit - credit) < 0.005,
  };
}

/**
 * Signed balances of the accounts named (by id or system key), for the query.
 * An account with no lines reads 0. Keyed by what was asked: the id, or the key.
 */
export async function accountBalances(
  scope: LocationScope,
  refs: { accountIds?: string[]; systemKeys?: SystemAccountKey[] },
  query: BalanceQuery = {},
): Promise<Map<string, { debit: number; credit: number; balance: number }>> {
  const { currency } = await accountingContext();
  const system = refs.systemKeys?.length ? await systemAccounts() : null;
  const wanted = new Map<string, string>(); // accountId → the key the caller used
  for (const id of refs.accountIds ?? []) wanted.set(String(id), String(id));
  for (const key of refs.systemKeys ?? []) {
    const account = system?.get(key);
    if (account) wanted.set(account.id, key);
  }
  const ids = idsOf([...wanted.keys()]);
  const accounts = ids.length
    ? await getDb().select({ _id: ledgerAccounts._id, type: ledgerAccounts.type }).from(ledgerAccounts).where(inArray(ledgerAccounts._id, ids))
    : [];
  const typeOf = new Map<string, AccountType>(accounts.map((account) => [account._id, account.type]));
  const totals = wanted.size
    ? await accountTotals(scope, { ...query, accountIds: [...wanted.keys()] })
    : [];
  const out = new Map<string, { debit: number; credit: number; balance: number }>();
  for (const [accountId, label] of wanted) {
    const row = totals.find((total) => total.accountId === idOf(accountId));
    const debit = row?.debit ?? 0;
    const credit = row?.credit ?? 0;
    const type = (typeOf.get(idOf(accountId)) ?? "asset") as AccountType;
    out.set(label, { debit, credit, balance: quantizeToCurrency(signedBalance(type, debit, credit), currency) });
  }
  return out;
}

/** One account's signed balance (by id or system key). */
export async function accountBalance(
  scope: LocationScope,
  ref: { accountId: string } | { systemKey: SystemAccountKey },
  query: BalanceQuery = {},
): Promise<number> {
  const label = "accountId" in ref ? ref.accountId : ref.systemKey;
  const map = await accountBalances(
    scope,
    "accountId" in ref ? { accountIds: [ref.accountId] } : { systemKeys: [ref.systemKey] },
    query,
  );
  return map.get(label)?.balance ?? 0;
}
