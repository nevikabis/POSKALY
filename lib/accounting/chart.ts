import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { byBytes } from "@/lib/access/pg-helpers";
import { auditCreate, auditUpdate } from "@/lib/audit";
import { getDb } from "@/lib/pg/client";
import { journalLines, ledgerAccounts } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { accountIdsIn, normalizeAccountingSettings } from "@/lib/settings/sections/accounting";
import { isAccountType, isSubtypeOf, type AccountSubtype, type AccountType } from "@/lib/accounting/account-types";
import { ensureSystemAccounts, resetAccountCaches } from "@/lib/accounting/accounts";
import { idOf } from "@/lib/accounting/books-db";
import { accountRecordOf, type AccountRecord } from "@/lib/accounting/books-records";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { accountTotals, ALL_BRANCHES } from "@/lib/accounting/trial-balance";
import { signedBalance } from "@/lib/accounting/account-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertWholeBusiness, type AccountingActor, type AccountingViewer } from "@/lib/accounting/accounting-actor";
import type { LocationScope } from "@/lib/access/scope";
import { businessDay } from "@/lib/dates/business-time";

/**
 * The chart of accounts as the screens use it (D-E10): every account with
 * its balance today, and the business's own accounts added, renamed,
 * renumbered, moved under a parent of the same type, deactivated.
 *
 * - System accounts keep their key, type and subtype, and are never
 *   deactivated (the rules post to them); their code and name are the
 *   business's to change.
 * - A custom account's type and subtype change only while no journal names it.
 * - Nothing is deleted. Deactivating takes an account out of the pickers; it
 *   is refused while the account holds a balance, has active children, or is
 *   mapped in Settings → Accounting.
 */

export interface AccountView {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  systemKey: SystemAccountKey | null;
  parentId: string | null;
  isSystem: boolean;
  isActive: boolean;
  description: string;
  /** Signed by type, across the branches the viewer sees. */
  balance: number;
  /** Whether a journal names it (its type is then fixed). */
  used: boolean;
}

const MAX_DEPTH = 3;

function toView(row: AccountRecord, balance: number, used: boolean): AccountView {
  return {
    id: row._id,
    code: row.code,
    name: row.name,
    type: row.type,
    subtype: row.subtype,
    systemKey: row.systemKey ?? null,
    parentId: row.parentId ?? null,
    isSystem: row.isSystem === true,
    isActive: row.isActive !== false,
    description: row.description ?? "",
    balance,
    used,
  };
}

/** Every account, by type then code, with its balance (as of today) in the viewer's branches. */
export async function listChart(viewer: AccountingViewer, now = new Date()): Promise<AccountView[]> {
  await ensureSystemAccounts();
  const { currency, timezone } = await accountingContext();
  const db = getDb();
  const [rows, totals, usedIds] = await Promise.all([
    db.select().from(ledgerAccounts).orderBy(asc(byBytes(ledgerAccounts.type)), asc(byBytes(ledgerAccounts.code))),
    accountTotals(viewer.scope, { asOf: businessDay(now, timezone) }),
    db.selectDistinct({ accountId: journalLines.accountId }).from(journalLines),
  ]);
  const byId = new Map(totals.map((row) => [row.accountId, row]));
  const used = new Set(usedIds.map((row) => row.accountId));
  return rows.map((row) => {
    const total = byId.get(row._id);
    const balance = total ? quantizeToCurrency(signedBalance(row.type, total.debit, total.credit), currency) : 0;
    return toView(accountRecordOf(row), balance, used.has(row._id));
  });
}

/** Accounts for a picker (a manual journal, Settings → Accounting; the ledger also offers deactivated ones). */
export async function activeAccounts(
  filter: { subtypes?: AccountSubtype[]; includeInactive?: boolean } = {},
): Promise<Array<Pick<AccountView, "id" | "code" | "name" | "type" | "subtype" | "systemKey" | "isSystem">>> {
  await ensureSystemAccounts();
  const conditions: SQL[] = [];
  if (!filter.includeInactive) conditions.push(eq(ledgerAccounts.isActive, true));
  if (filter.subtypes) conditions.push(filter.subtypes.length ? inArray(ledgerAccounts.subtype, filter.subtypes) : sql`false`);
  const rows = await getDb().select().from(ledgerAccounts).where(and(...conditions)).orderBy(asc(byBytes(ledgerAccounts.code)));
  return rows.map((row) => ({
    id: row._id,
    code: row.code,
    name: row.name,
    type: row.type,
    subtype: row.subtype,
    systemKey: row.systemKey ?? null,
    isSystem: row.isSystem === true,
  }));
}

export interface AccountInput {
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  parentId?: string | null;
  description?: string | null;
}

/** Whether a journal line names the account (its type is then fixed). */
async function accountUsed(accountId: string): Promise<boolean> {
  const [row] = await getDb().select({ id: journalLines._id }).from(journalLines).where(eq(journalLines.accountId, accountId)).limit(1);
  return Boolean(row);
}

/** Whether an account sits under this one (an active one, when asked). */
async function hasChildren(accountId: string, activeOnly = false): Promise<boolean> {
  const conditions: SQL[] = [eq(ledgerAccounts.parentId, accountId)];
  if (activeOnly) conditions.push(eq(ledgerAccounts.isActive, true));
  const [row] = await getDb().select({ id: ledgerAccounts._id }).from(ledgerAccounts).where(and(...conditions)).limit(1);
  return Boolean(row);
}

async function depthOf(accountId: string | null, seen = new Set<string>()): Promise<number> {
  let depth = 0;
  let cursor = accountId;
  while (cursor) {
    if (seen.has(cursor)) throw new ValidationError({ parentId: ["An account cannot sit under itself"] });
    seen.add(cursor);
    depth += 1;
    const [parent] = await getDb().select({ parentId: ledgerAccounts.parentId }).from(ledgerAccounts).where(eq(ledgerAccounts._id, cursor)).limit(1);
    cursor = parent?.parentId ?? null;
  }
  return depth;
}

/** Levels of accounts under one (0 when none), so a moved branch of the tree keeps within the depth. */
async function subtreeHeight(accountId: string): Promise<number> {
  let height = 0;
  let frontier = [accountId];
  while (frontier.length > 0 && height <= MAX_DEPTH) {
    const children = await getDb().select({ _id: ledgerAccounts._id }).from(ledgerAccounts).where(inArray(ledgerAccounts.parentId, frontier));
    if (children.length === 0) break;
    height += 1;
    frontier = children.map((child) => child._id);
  }
  return height;
}

async function checkParent(parentId: string | null | undefined, type: AccountType, selfId?: string): Promise<string | null> {
  if (!parentId) return null;
  if (!isValidId(parentId)) throw new ValidationError({ parentId: ["Choose a parent account"] });
  const [parent] = await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(parentId))).limit(1);
  if (!parent) throw new ValidationError({ parentId: ["Choose a parent account"] });
  if (parent.isActive === false) throw new ValidationError({ parentId: ["The parent account is deactivated"] });
  if (parent.type !== type) throw new ValidationError({ parentId: ["The parent must be of the same type"] });
  if (selfId && parent._id === selfId) throw new ValidationError({ parentId: ["An account cannot sit under itself"] });
  const seen = new Set<string>(selfId ? [selfId] : []);
  const below = selfId ? await subtreeHeight(selfId) : 0;
  if ((await depthOf(parent._id, seen)) + below >= MAX_DEPTH) {
    throw new ValidationError({ parentId: [`Accounts nest at most ${MAX_DEPTH} levels deep`] });
  }
  return parent._id;
}

function checkTyping(type: unknown, subtype: unknown): { type: AccountType; subtype: AccountSubtype } {
  if (!isAccountType(type)) throw new ValidationError({ type: ["Choose a type"] });
  if (!isSubtypeOf(type, subtype)) throw new ValidationError({ subtype: ["Choose what the account is for"] });
  return { type, subtype };
}

function clean(text: string | null | undefined, max: number): string {
  return String(text ?? "").trim().slice(0, max);
}

export async function createAccount(input: AccountInput, actor: AccountingActor): Promise<AccountView> {
  assertWholeBusiness(actor, "change the chart of accounts");
  const code = clean(input.code, 20);
  const name = clean(input.name, 120);
  if (!code) throw new ValidationError({ code: ["Enter a code"] });
  if (!name) throw new ValidationError({ name: ["Enter a name"] });
  const typing = checkTyping(input.type, input.subtype);
  const parentId = await checkParent(input.parentId, typing.type);
  let created: AccountRecord;
  try {
    const [row] = await getDb()
      .insert(ledgerAccounts)
      .values({ code, name, ...typing, parentId, description: clean(input.description, 500) || null, isSystem: false, isActive: true })
      .returning();
    created = accountRecordOf(row!);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(`Code ${code} is already used by another account`);
    throw error;
  }
  await auditCreate(actor.audit, "account", created._id, { code, name, type: typing.type, subtype: typing.subtype }, `${code} ${name}`);
  return toView(created, 0, false);
}

export interface AccountUpdate {
  code?: string;
  name?: string;
  type?: AccountType;
  subtype?: AccountSubtype;
  parentId?: string | null;
  description?: string | null;
  isActive?: boolean;
}

/** One account's signed balance in a scope (as of today). */
async function balanceIn(account: Pick<AccountRecord, "_id" | "type">, scope: LocationScope): Promise<number> {
  const { currency, timezone } = await accountingContext();
  const [total] = await accountTotals(scope, { accountIds: [account._id], asOf: businessDay(new Date(), timezone) });
  return total ? quantizeToCurrency(signedBalance(account.type, total.debit, total.credit), currency) : 0;
}

async function mappedAccountIds(): Promise<string[]> {
  return accountIdsIn(normalizeAccountingSettings(((await getSettingsLean()) as { accounting?: unknown }).accounting));
}

export async function updateAccount(id: string, input: AccountUpdate, actor: AccountingActor): Promise<AccountView> {
  assertWholeBusiness(actor, "change the chart of accounts");
  if (!isValidId(id)) throw new NotFoundError("Account");
  const [found] = await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(id))).limit(1);
  if (!found) throw new NotFoundError("Account");
  const current = accountRecordOf(found);
  const used = await accountUsed(current._id);
  const set: Record<string, unknown> = {};

  if (input.code !== undefined) {
    const code = clean(input.code, 20);
    if (!code) throw new ValidationError({ code: ["Enter a code"] });
    set.code = code;
  }
  if (input.name !== undefined) {
    const name = clean(input.name, 120);
    if (!name) throw new ValidationError({ name: ["Enter a name"] });
    set.name = name;
  }
  if (input.description !== undefined) set.description = clean(input.description, 500);

  let type = current.type;
  if (input.type !== undefined || input.subtype !== undefined) {
    const typing = checkTyping(input.type ?? current.type, input.subtype ?? current.subtype);
    const changes = typing.type !== current.type || typing.subtype !== current.subtype;
    if (changes && current.isSystem) throw new ValidationError({ type: ["A system account keeps its type"] });
    // Settings → Accounting picks cash and bank accounts by their kind: a mapped one keeps it.
    if (changes && (await mappedAccountIds()).includes(current._id)) {
      throw new ConflictError("Settings → Accounting uses this account: choose another there first");
    }
    if (typing.type !== current.type && used) {
      throw new ValidationError({ type: ["Journals name this account: its type can no longer change"] });
    }
    if (typing.type !== current.type && (await hasChildren(current._id))) {
      throw new ValidationError({ type: ["Accounts sit under this one: move them first"] });
    }
    type = typing.type;
    set.type = typing.type;
    set.subtype = typing.subtype;
  }
  if (input.parentId !== undefined) {
    set.parentId = await checkParent(input.parentId, type, current._id);
  } else if (type !== current.type && current.parentId) {
    set.parentId = null;
  }

  if (input.isActive !== undefined && input.isActive !== (current.isActive !== false)) {
    if (!input.isActive) {
      if (current.isSystem) throw new ValidationError({ isActive: ["A system account cannot be deactivated"] });
      if ((await mappedAccountIds()).includes(current._id)) {
        throw new ConflictError("Settings → Accounting uses this account: choose another there first");
      }
      if (await hasChildren(current._id, true)) {
        throw new ConflictError("Active accounts sit under this one: deactivate or move them first");
      }
      const [total] = await accountTotals(ALL_BRANCHES, { accountIds: [current._id] });
      if (total && Math.abs(total.debit - total.credit) >= 0.005) {
        throw new ConflictError("This account holds a balance: move it with a journal first");
      }
    }
    set.isActive = input.isActive;
  }

  if (Object.keys(set).length === 0) return toView(current, await balanceIn(current, actor.scope), used);
  let updated: AccountRecord | null;
  try {
    const [row] = await getDb()
      .update(ledgerAccounts)
      .set(set as Partial<typeof ledgerAccounts.$inferInsert>)
      .where(eq(ledgerAccounts._id, current._id))
      .returning();
    updated = row ? accountRecordOf(row) : null;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(`Code ${String(set.code)} is already used by another account`);
    throw error;
  }
  if (!updated) throw new NotFoundError("Account");
  // A system account renumbered or renamed: the posting core's cached copy must follow.
  resetAccountCaches();
  const before = Object.fromEntries(Object.keys(set).map((key) => [key, (current as unknown as Record<string, unknown>)[key] ?? null]));
  await auditUpdate(actor.audit, "account", updated._id, before, set, `${updated.code} ${updated.name}`);
  return toView(updated, await balanceIn(updated, actor.scope), used);
}
