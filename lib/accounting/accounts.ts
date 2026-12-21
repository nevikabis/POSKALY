import { eq, inArray } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import type { AccountType } from "@/lib/accounting/account-types";
import { idOf, idsOf } from "@/lib/accounting/books-db";
import {
  SYSTEM_ACCOUNTS,
  SYSTEM_ACCOUNT_KEYS,
  type SystemAccountKey,
} from "@/lib/accounting/system-accounts";
import type { AccountRef } from "@/lib/accounting/journal-lines";

/**
 * The chart of accounts as the posting core reads it: the system accounts
 * made sure of, and account references resolved to rows.
 *
 * The system accounts are created at install (`installDefaults`), by
 * `pnpm db:seed`, and on first use: the first journal posted in a process
 * calls `ensureSystemAccounts`, so an install that predates a key added to
 * `SYSTEM_ACCOUNTS` gets it the next time anything posts.
 */

export interface ResolvedAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
}

export class UnknownAccountError extends Error {
  readonly code = "ACCOUNT_UNKNOWN";
  constructor(readonly ref: string) {
    super(`No such account: ${ref}`);
    this.name = "UnknownAccountError";
  }
}

export class InactiveAccountError extends Error {
  readonly code = "ACCOUNT_INACTIVE";
  constructor(readonly accountCode: string) {
    super(`Account ${accountCode} is deactivated`);
    this.name = "InactiveAccountError";
  }
}

let systemCache: Map<SystemAccountKey, ResolvedAccount> | null = null;
let ensuring: Promise<Map<SystemAccountKey, ResolvedAccount>> | null = null;

/** Test seam: forget the system accounts read (a test that empties the table). */
export function resetAccountCaches(): void {
  systemCache = null;
  ensuring = null;
}

type AccountRow = Pick<typeof ledgerAccounts.$inferSelect, "_id" | "code" | "name" | "type" | "systemKey" | "isActive">;

function toResolved(row: AccountRow): ResolvedAccount {
  return {
    id: row._id,
    code: row.code,
    name: row.name,
    type: row.type,
    systemKey: row.systemKey ?? null,
    isActive: row.isActive !== false,
  };
}

/** The next code after `code` nobody holds: "1000" → "1001"; a non-number gains "-2", "-3"… */
export function nextFreeCode(code: string, taken: Set<string>): string {
  if (/^\d+$/.test(code)) {
    for (let candidate = Number(code) + 1; candidate < Number(code) + 1000; candidate += 1) {
      const text = String(candidate).padStart(code.length, "0");
      if (!taken.has(text)) return text;
    }
  }
  for (let n = 2; ; n += 1) {
    const text = `${code}-${n}`;
    if (!taken.has(text)) return text;
  }
}

/**
 * Creates every system account that is missing, each at its default code (or
 * the next free one when a custom account already took it). Safe to run any
 * number of times and from several processes at once: the unique `systemKey`
 * index lets one insert win and the others read it.
 */
export async function ensureSystemAccounts(): Promise<{ created: number }> {
  const db = getDb();
  const existing = await db.select({ code: ledgerAccounts.code, systemKey: ledgerAccounts.systemKey }).from(ledgerAccounts);
  const haveKeys = new Set(existing.map((row) => row.systemKey).filter(Boolean));
  const taken = new Set(existing.map((row) => row.code));
  let created = 0;
  for (const key of SYSTEM_ACCOUNT_KEYS) {
    if (haveKeys.has(key)) continue;
    const definition = SYSTEM_ACCOUNTS[key];
    let code = taken.has(definition.code) ? nextFreeCode(definition.code, taken) : definition.code;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await db.insert(ledgerAccounts).values({
          code,
          name: definition.name,
          type: definition.type,
          subtype: definition.subtype,
          systemKey: key,
          isSystem: true,
          isActive: true,
        });
        taken.add(code);
        created += 1;
        break;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // Another process made this key meanwhile, or took the code.
        const [made] = await db.select({ id: ledgerAccounts._id }).from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, key)).limit(1);
        if (made) break;
        taken.add(code);
        code = nextFreeCode(code, taken);
      }
    }
  }
  if (created > 0) systemCache = null;
  return { created };
}

/** The system accounts by key, made sure of once per process. */
export async function systemAccounts(): Promise<Map<SystemAccountKey, ResolvedAccount>> {
  if (systemCache) return systemCache;
  ensuring ??= (async () => {
    await ensureSystemAccounts();
    const rows = await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts.isSystem, true));
    const map = new Map<SystemAccountKey, ResolvedAccount>();
    for (const row of rows) {
      if (row.systemKey) map.set(row.systemKey, toResolved(row));
    }
    systemCache = map;
    return map;
  })().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

export async function systemAccount(key: SystemAccountKey): Promise<ResolvedAccount> {
  const account = (await systemAccounts()).get(key);
  if (!account) throw new UnknownAccountError(key);
  return account;
}

/**
 * Every account the refs name, by ref. A missing account throws; an inactive
 * one throws only when `requireActive` (a journal typed by hand), since an
 * automatic posting must still land where the business's mapping pointed.
 */
export async function resolveAccountRefs(
  refs: readonly AccountRef[],
  { requireActive = false }: { requireActive?: boolean } = {},
): Promise<ResolvedAccount[]> {
  const ids = idsOf(refs.flatMap((ref) => ("accountId" in ref ? [ref.accountId] : [])));
  const byId = new Map<string, ResolvedAccount>();
  if (ids.length > 0) {
    const rows = await getDb().select().from(ledgerAccounts).where(inArray(ledgerAccounts._id, ids));
    for (const row of rows) byId.set(row._id, toResolved(row));
  }
  const system = refs.some((ref) => "systemKey" in ref) ? await systemAccounts() : null;
  return refs.map((ref) => {
    const account = "systemKey" in ref ? system!.get(ref.systemKey) : byId.get(idOf(ref.accountId));
    if (!account) throw new UnknownAccountError("systemKey" in ref ? ref.systemKey : String(ref.accountId));
    if (requireActive && !account.isActive) throw new InactiveAccountError(account.code);
    return account;
  });
}
