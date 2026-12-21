import "server-only";

import { and, inArray, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { businessDay } from "@/lib/dates/business-time";
import { accountingContextOf } from "@/lib/accounting/accounting-context";
import type { AccountType } from "@/lib/accounting/account-types";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { normalizeFiscalYearStart, type FiscalYearStart } from "@/lib/accounting/statements/statement-period";
import type { StatementAccount } from "@/lib/accounting/statements/statement-shapes";

/**
 * What every statement reads from the settings: the business timezone its
 * days are counted in, the one currency, the fiscal year start its presets
 * count from, the business's name for an exported file, and today (the
 * business day now).
 */
export interface StatementContext {
  timezone: string;
  currency: string;
  fiscalYearStart: FiscalYearStart;
  businessName: string;
  today: string;
}

export async function statementContext(now = new Date()): Promise<StatementContext> {
  const settings = await getSettingsLean();
  const { timezone, currency } = accountingContextOf(settings);
  const general = (settings.general ?? {}) as { storeName?: string; fiscalYearStart?: unknown };
  return {
    timezone,
    currency,
    fiscalYearStart: normalizeFiscalYearStart(general.fiscalYearStart),
    businessName: String(general.storeName ?? "").trim(),
    today: businessDay(now, timezone),
  };
}

/** An account as the statements read it: a ledger_accounts row, by shape. */
export interface StatementAccountSource {
  _id: unknown;
  code: string;
  name: string;
  type: string;
  subtype: StatementAccount["subtype"];
  systemKey?: string | null;
  parentId?: unknown;
  isActive?: boolean | null;
}

export function toStatementAccount(account: StatementAccountSource): StatementAccount {
  return {
    id: String(account._id),
    code: account.code,
    name: account.name,
    type: account.type as AccountType,
    subtype: account.subtype,
    systemKey: (account.systemKey as SystemAccountKey | null | undefined) ?? null,
    parentId: account.parentId ? String(account.parentId) : null,
    isActive: account.isActive !== false,
  };
}

/** The chart, as the statements read it (every account; inactive ones keep their history). */
export async function statementAccounts(filter: { types?: AccountType[]; ids?: string[] } = {}): Promise<StatementAccount[]> {
  const conditions: SQL[] = [];
  if (filter.types) conditions.push(inArray(ledgerAccounts.type, filter.types));
  if (filter.ids) conditions.push(inArray(ledgerAccounts._id, filter.ids.map((id) => id.toLowerCase())));
  const rows = await getDb()
    .select({
      _id: ledgerAccounts._id,
      code: ledgerAccounts.code,
      name: ledgerAccounts.name,
      type: ledgerAccounts.type,
      subtype: ledgerAccounts.subtype,
      systemKey: ledgerAccounts.systemKey,
      parentId: ledgerAccounts.parentId,
      isActive: ledgerAccounts.isActive,
    })
    .from(ledgerAccounts)
    .where(conditions.length > 0 ? and(...conditions) : undefined);
  return rows.map(toStatementAccount);
}

/**
 * A branch filter as typed, or none. A branch outside the viewer's scope
 * reads nothing (G1's balance readers match no line), never another
 * branch's figures.
 */
export function branchFilter(locationId: string | null | undefined): string | null {
  return locationId && /^[0-9a-f]{24}$/i.test(locationId) ? locationId : null;
}
