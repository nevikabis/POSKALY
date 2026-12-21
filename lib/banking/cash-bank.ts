import "server-only";

import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { auditSettingsChange } from "@/lib/audit";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { businessDay } from "@/lib/dates/business-time";
import { ensureSystemAccounts, nextFreeCode } from "@/lib/accounting/accounts";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { createAccount, type AccountView } from "@/lib/accounting/chart";
import { canManageAccounts, seesWholeBusiness } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { MONEY_ACCOUNT_SUBTYPES } from "@/lib/accounting/money-methods";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { accountBalances } from "@/lib/accounting/trial-balance";
import { requireOpenBranch } from "@/lib/accounting/money-docs";
import type { BankingActor, BankingViewer } from "@/lib/banking/fund-transfers";
import { normalizeAccountingSettings } from "@/lib/settings/sections/accounting";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { byBytes } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { getSettingsLean, loadSettingsDraft } from "@/lib/settings/settings-store";

/**
 * Cash and bank (G2): the money accounts of the chart with their balances,
 * where Settings → Accounting points each branch's cash and the bank, and the
 * quick way to add one ("Add bank account" / "Add cash account" for a
 * branch) — an account of the chart like any other (G1's rules: the whole
 * business, `accounting.manage_accounts`), mapped as the branch's cash in the
 * same step when asked (`settings.accounting`).
 */

export interface MoneyAccountRow {
  id: string;
  code: string;
  name: string;
  subtype: string;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
  /** Signed (an overdrawn bank reads below zero), in the viewer's branches, as of today. */
  balance: number;
  /** The branches whose cash this account is (Settings → Accounting). */
  cashOf: Array<{ id: string; name: string }>;
  isDefaultBank: boolean;
  /** Till tenders whose money lands here (card, bank, manual). */
  tenders: string[];
}

export interface CashBankOverview {
  currency: string;
  asOfDay: string;
  accounts: MoneyAccountRow[];
  /** A till's cash taken out, until banked or spent (`cash_in_transit`). */
  transit: { id: string; code: string; name: string; balance: number } | null;
  branches: Array<{ id: string; name: string; cashAccountId: string | null }>;
  scoped: boolean;
  can: { addAccount: boolean; mapBranch: boolean; transfer: boolean; open: boolean };
}

export async function cashBankOverview(viewer: BankingViewer): Promise<CashBankOverview> {
  await ensureSystemAccounts();
  const db = getDb();
  const [{ currency, timezone }, settingsDoc, rows, [transit], branches] = await Promise.all([
    accountingContext(),
    getSettingsLean(),
    db
      .select()
      .from(ledgerAccounts)
      .where(inArray(ledgerAccounts.subtype, [...MONEY_ACCOUNT_SUBTYPES]))
      .orderBy(desc(ledgerAccounts.isActive), asc(byBytes(ledgerAccounts.code))),
    db.select().from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, "cash_in_transit")).limit(1),
    visibleBranches(viewer.scope),
  ]);
  const asOfDay = businessDay(new Date(), timezone);
  const settings = normalizeAccountingSettings((settingsDoc as { accounting?: unknown }).accounting);
  const ids = [...rows.map((row) => row._id), ...(transit ? [transit._id] : [])];
  const balances = await accountBalances(viewer.scope, { accountIds: ids }, { asOf: asOfDay });
  const branchName = new Map(branches.map((branch) => [branch._id, branch.name]));
  const cashOf = new Map<string, Array<{ id: string; name: string }>>();
  for (const entry of settings.branchCashAccounts) {
    if (!branchName.has(entry.locationId)) continue;
    cashOf.set(entry.accountId, [...(cashOf.get(entry.accountId) ?? []), { id: entry.locationId, name: branchName.get(entry.locationId)! }]);
  }
  return {
    currency,
    asOfDay,
    accounts: rows.map((row) => {
      const id = row._id;
      return {
        id,
        code: row.code,
        name: row.name,
        subtype: row.subtype,
        systemKey: (row.systemKey ?? null) as SystemAccountKey | null,
        isActive: row.isActive !== false,
        balance: balances.get(id)?.balance ?? 0,
        cashOf: cashOf.get(id) ?? [],
        isDefaultBank: settings.defaultBankAccountId === id,
        tenders: (["card", "bank", "manual"] as const).filter((key) => settings.tenderAccounts[key] === id),
      };
    }),
    transit: transit ? { id: transit._id, code: transit.code, name: transit.name, balance: balances.get(transit._id)?.balance ?? 0 } : null,
    branches: branches.map((branch) => ({
      id: branch._id,
      name: branch.name,
      cashAccountId: settings.branchCashAccounts.find((entry) => entry.locationId === branch._id)?.accountId ?? null,
    })),
    scoped: !seesWholeBusiness(viewer),
    can: {
      addAccount: canManageAccounts(viewer),
      mapBranch: hasPermission(viewer.permissions, "settings.accounting") && seesWholeBusiness(viewer),
      transfer: hasPermission(viewer.permissions, "accounting.transfers"),
      open: hasPermission(viewer.permissions, "accounting.journal") && seesWholeBusiness(viewer),
    },
  };
}

export interface CreateMoneyAccountInput {
  kind: "bank" | "cash";
  name: string;
  code?: string | null;
  description?: string | null;
  /** A cash account: make it this branch's cash in Settings → Accounting. */
  locationId?: string | null;
}

/**
 * A new bank or cash account in the chart (an asset of subtype bank or
 * cash), at the next free code after the system one when none is given; a
 * cash account can become a branch's cash at once (`settings.accounting`).
 */
export async function createMoneyAccount(input: CreateMoneyAccountInput, actor: BankingActor): Promise<AccountView> {
  if (!hasPermission(actor.permissions, "accounting.manage_accounts")) throw new AuthorizationError("You cannot change the chart of accounts");
  const mapTo = input.kind === "cash" ? input.locationId || null : null;
  if (input.locationId && input.kind !== "cash") throw new ValidationError({ locationId: ["Only a cash account is a branch's cash"] });
  if (mapTo) {
    if (!hasPermission(actor.permissions, "settings.accounting")) throw new AuthorizationError("You cannot change Settings → Accounting");
    await requireOpenBranch(mapTo);
  }
  await ensureSystemAccounts();
  let code = input.code?.trim();
  if (!code) {
    const taken = new Set((await getDb().select({ code: ledgerAccounts.code }).from(ledgerAccounts)).map((row) => row.code));
    code = nextFreeCode(input.kind === "bank" ? "1100" : "1000", taken);
  }
  const account = await createAccount({ code, name: input.name, type: "asset", subtype: input.kind, description: input.description ?? null }, actor);
  if (mapTo) {
    const settings = await loadSettingsDraft();
    const before = normalizeAccountingSettings((settings.toObject() as { accounting?: unknown }).accounting);
    const branchCashAccounts = [
      ...before.branchCashAccounts.filter((entry) => entry.locationId !== mapTo.toLowerCase()),
      { locationId: mapTo.toLowerCase(), accountId: account.id.toLowerCase() },
    ];
    settings.set("accounting.branchCashAccounts", branchCashAccounts);
    await settings.save();
    invalidateSettingsCache();
    await auditSettingsChange(actor.audit, "accounting", { branchCashAccounts: before.branchCashAccounts }, { branchCashAccounts });
  }
  return account;
}
