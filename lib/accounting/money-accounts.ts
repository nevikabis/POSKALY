import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, eq, inArray, notInArray, or, type SQL } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { byBytes } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts, locations } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeAccountingSettings } from "@/lib/settings/sections/accounting";
import { ensureSystemAccounts, resolveAccountRefs, systemAccount } from "@/lib/accounting/accounts";
import { idOf } from "@/lib/accounting/books-db";
import { accountRecordOf, type AccountRecord } from "@/lib/accounting/books-records";
import { postingAccountsFrom } from "@/lib/accounting/postings";
import { MONEY_ACCOUNT_SUBTYPES, type MoneyMethod } from "@/lib/accounting/money-methods";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The accounts money is kept in (G2): every active account of subtype cash
 * or bank in the chart (the system `cash_on_hand` and `bank`, a branch's own
 * cash, a second bank), and, where money is paid out or moved, the system
 * `cash_in_transit` that holds a till's cash taken out until it is banked or
 * spent (G1's decision 1).
 *
 * A document stores the account it chose (`accountId`): its journal never
 * depends on what Settings → Accounting says later.
 *
 * A cash account is a branch's (Q1, the owner's decision on open question 2):
 * someone limited to some branches draws only on their branches' own cash —
 * a Mall expense paid from Main's cash moved Main's cash book while its
 * journal said Mall. Bank accounts and the till's cash in transit are the
 * whole business's and stay open to them.
 */

export interface MoneyAccountOption {
  id: string;
  code: string;
  name: string;
  subtype: string;
  systemKey: SystemAccountKey | null;
}

/** The account `requireMoneyAccount` answers: its row as a record. */
export type MoneyAccountRecord = Omit<AccountRecord, "_id"> & { _id: string };

/** An account as the money checks read it: its id, code and kind. */
type MoneyAccountLike = { _id: unknown; code: string; subtype: string; systemKey?: string | null };

const TRANSIT: SystemAccountKey = "cash_in_transit";

/**
 * The cash accounts a scope draws on: each of its branches' own cash
 * (Settings → Accounting's mapping, else `cash_on_hand`, which every branch
 * without its own shares). Null for someone at every branch: any.
 */
async function cashAccountsWithin(scope: LocationScope): Promise<Set<string> | null> {
  if (scope.locationIds === null) return null;
  const settings = await getSettingsLean();
  const accounts = postingAccountsFrom((settings as { accounting?: unknown }).accounting);
  const resolved = await resolveAccountRefs(scope.locationIds.map((locationId) => accounts.cash(locationId)));
  return new Set(resolved.map((account) => account.id));
}

const isCash = (account: Pick<MoneyAccountLike, "subtype">) => account.subtype === "cash";

/**
 * The branch whose cash an account is, when that is one branch: Settings →
 * Accounting maps the account to it alone, or it is the system cash on hand
 * and exactly one branch has no cash of its own. Null for a bank, the cash in
 * transit, or cash several branches share. A money document stores it, so its
 * journal books each account at its own branch whatever Settings says later.
 */
export async function cashBranchOf(account: Pick<MoneyAccountLike, "_id" | "subtype" | "systemKey">): Promise<string | null> {
  if (!isCash(account)) return null;
  const mapping = normalizeAccountingSettings(((await getSettingsLean()) as { accounting?: unknown }).accounting).branchCashAccounts;
  const id = idOf(account._id);
  const mapped = mapping.filter((entry) => entry.accountId === id);
  if (mapped.length > 0) return mapped.length === 1 ? mapped[0]!.locationId : null;
  if (account.systemKey !== "cash_on_hand") return null;
  const mappedBranches = mapping.map((entry) => entry.locationId).filter((value) => isValidId(value));
  const unmapped = await getDb()
    .select({ _id: locations._id })
    .from(locations)
    .where(mappedBranches.length ? notInArray(locations._id, mappedBranches) : undefined)
    .limit(2);
  return unmapped.length === 1 ? unmapped[0]!._id : null;
}

/**
 * Refuses another branch's cash to someone limited to some branches (Q1's
 * rule): every place money is drawn — a money document's account, a manual
 * journal's lines — asks it.
 */
export async function assertOwnCash(accounts: ReadonlyArray<Pick<MoneyAccountLike, "_id" | "code" | "subtype">>, scope: LocationScope): Promise<void> {
  const cash = accounts.filter(isCash);
  if (cash.length === 0) return;
  const ownCash = await cashAccountsWithin(scope);
  if (!ownCash) return;
  const other = cash.find((account) => !ownCash.has(idOf(account._id)));
  if (other) throw new AuthorizationError(`Account ${other.code} is another branch's cash: use your branch's cash or a bank account`);
}

/**
 * The money accounts a form offers the person, by code: only their branches'
 * cash when they are limited to some. `withTransit` adds `cash_in_transit`
 * (pay-outs, transfers).
 */
export async function moneyAccountOptions({ scope, withTransit = false }: { scope: LocationScope; withTransit?: boolean }): Promise<MoneyAccountOption[]> {
  await ensureSystemAccounts();
  const ownCash = await cashAccountsWithin(scope);
  const kinds: SQL[] = [inArray(ledgerAccounts.subtype, [...MONEY_ACCOUNT_SUBTYPES])];
  if (withTransit) kinds.push(eq(ledgerAccounts.systemKey, TRANSIT));
  const all = await getDb()
    .select()
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.isActive, true), or(...kinds)))
    .orderBy(asc(byBytes(ledgerAccounts.code)));
  const rows = ownCash ? all.filter((row) => !isCash(row) || ownCash.has(row._id)) : all;
  return rows.map((row) => ({
    id: row._id,
    code: row.code,
    name: row.name,
    subtype: row.subtype,
    systemKey: row.systemKey ?? null,
  }));
}

/**
 * The account a document names, checked: it exists, is active, and holds
 * money (cash or bank; `cash_in_transit` when allowed) — 400 on the field —
 * and, for a person limited to some branches, is not another branch's cash
 * (403).
 */
export async function requireMoneyAccount(
  id: string,
  { scope, withTransit = false, field = "accountId" }: { scope: LocationScope; withTransit?: boolean; field?: string },
): Promise<MoneyAccountRecord> {
  const [row] = isValidId(id) ? await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(id))).limit(1) : [];
  if (!row) throw new ValidationError({ [field]: ["Choose a cash or bank account"] });
  const account = accountRecordOf(row);
  if (account.isActive === false) throw new ValidationError({ [field]: [`Account ${account.code} is deactivated`] });
  const transit = withTransit && account.systemKey === TRANSIT;
  if (!transit && !(MONEY_ACCOUNT_SUBTYPES as readonly string[]).includes(account.subtype)) {
    throw new ValidationError({ [field]: [`Account ${account.code} is not a cash or bank account`] });
  }
  await assertOwnCash([account], scope);
  return account as MoneyAccountRecord;
}

/**
 * Where a payment method's money lands at a branch when the person did not
 * pick an account: Settings → Accounting's mapping (the branch's cash for
 * cash; the card/bank/other tender account, else the default bank), with the
 * system accounts behind every gap — exactly what a till sale of that tender
 * posts to.
 */
export async function defaultMoneyAccountId(method: MoneyMethod, locationId: string | null): Promise<string> {
  const settings = await getSettingsLean();
  const accounts = postingAccountsFrom((settings as { accounting?: unknown }).accounting);
  const ref = method === "cash" ? accounts.cash(locationId) : accounts.tender(method, locationId);
  const [resolved] = await resolveAccountRefs([ref]);
  if (!resolved!.isActive) {
    // A mapping left pointing at a deactivated account: the system account of the kind instead.
    return (await systemAccount(method === "cash" ? "cash_on_hand" : "bank")).id;
  }
  return resolved!.id;
}
