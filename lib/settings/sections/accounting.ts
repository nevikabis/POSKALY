import { isRecord } from "@/lib/utils";
import { addProblem, has, type SectionProblems } from "./shared";

/**
 * Settings → Accounting (D-E10): which of the business's own accounts the
 * posting rules use where a rule says "the cash" or "the bank".
 *
 * - `branchCashAccounts`: a branch's cash (its tills' drawers and its safe).
 *   A branch not listed uses the system `cash_on_hand` account.
 * - `defaultBankAccountId`: where money paid by bank lands; none = the
 *   system `bank` account.
 * - `tenderAccounts`: per till tender, the account its money lands in. Card
 *   and bank default to the default bank; manual (cheques, mobile wallets
 *   typed as "other") defaults to the branch's cash, as main-app kept it in
 *   the drawer.
 * - `accountantTools`: whether the menu offers the accountant's pages
 *   (journals, the chart, the ledger, the trial balance, periods, the books
 *   check, bank reconciliation, fixed assets). Off, a shop that keeps no
 *   books by hand sees the statements and money in and out only; the pages
 *   still open by their address for whoever holds `accounting.view`. On by
 *   default.
 *
 * Accounts are named by id; an id that names no account (or a deactivated
 * one) is refused on save by the route, which can read the chart. Readers
 * fall back to the defaults on anything malformed. Client-safe.
 */

export const ACCOUNTING_TENDER_KEYS = ["card", "bank", "manual"] as const;
export type AccountingTenderKey = (typeof ACCOUNTING_TENDER_KEYS)[number];

export interface AccountingSettings {
  branchCashAccounts: Array<{ locationId: string; accountId: string }>;
  defaultBankAccountId: string | null;
  tenderAccounts: Record<AccountingTenderKey, string | null>;
  accountantTools: boolean;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const isId = (value: unknown): value is string => typeof value === "string" && OBJECT_ID.test(value);
const readId = (value: unknown): string | null => (isId(value) ? value.toLowerCase() : null);

export function normalizeAccountingSettings(raw: unknown): AccountingSettings {
  const stored = isRecord(raw) ? raw : {};
  const seen = new Set<string>();
  const branchCashAccounts: AccountingSettings["branchCashAccounts"] = [];
  for (const entry of Array.isArray(stored.branchCashAccounts) ? stored.branchCashAccounts : []) {
    if (!isRecord(entry)) continue;
    const locationId = readId(entry.locationId);
    const accountId = readId(entry.accountId);
    if (!locationId || !accountId || seen.has(locationId)) continue;
    seen.add(locationId);
    branchCashAccounts.push({ locationId, accountId });
  }
  const tenders = isRecord(stored.tenderAccounts) ? stored.tenderAccounts : {};
  return {
    branchCashAccounts,
    defaultBankAccountId: readId(stored.defaultBankAccountId),
    tenderAccounts: {
      card: readId(tenders.card),
      bank: readId(tenders.bank),
      manual: readId(tenders.manual),
    },
    accountantTools: stored.accountantTools !== false,
  };
}

/** Every account id the settings name, for the route's "does it exist and is it active" check. */
export function accountIdsIn(settings: AccountingSettings): string[] {
  return [
    ...settings.branchCashAccounts.map((entry) => entry.accountId),
    ...(settings.defaultBankAccountId ? [settings.defaultBankAccountId] : []),
    ...ACCOUNTING_TENDER_KEYS.map((key) => settings.tenderAccounts[key]).filter((id): id is string => Boolean(id)),
  ];
}

/** Validates a Settings → Accounting save's shape in place (the route checks the ids exist). */
export function accountingProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  if (has(data, "branchCashAccounts")) {
    const value = data.branchCashAccounts;
    if (!Array.isArray(value)) {
      addProblem(problems, "accounting.branchCashAccounts", "branchCashAccounts must be a list");
    } else {
      const branches = new Set<string>();
      value.forEach((entry, index) => {
        if (!isRecord(entry) || !isId(entry.locationId) || !isId(entry.accountId)) {
          addProblem(problems, `accounting.branchCashAccounts.${index}`, "Choose a branch and a cash account");
          return;
        }
        if (branches.has(entry.locationId.toLowerCase())) {
          addProblem(problems, `accounting.branchCashAccounts.${index}`, "A branch has one cash account");
        }
        branches.add(entry.locationId.toLowerCase());
      });
    }
  }
  if (has(data, "defaultBankAccountId") && data.defaultBankAccountId !== null && !isId(data.defaultBankAccountId)) {
    addProblem(problems, "accounting.defaultBankAccountId", "Choose a bank account");
  }
  if (has(data, "tenderAccounts")) {
    const value = data.tenderAccounts;
    if (!isRecord(value)) {
      addProblem(problems, "accounting.tenderAccounts", "tenderAccounts must be an object");
    } else {
      for (const key of ACCOUNTING_TENDER_KEYS) {
        if (has(value, key) && value[key] !== null && !isId(value[key])) {
          addProblem(problems, `accounting.tenderAccounts.${key}`, "Choose an account");
        }
      }
    }
  }
  if (has(data, "accountantTools") && typeof data.accountantTools !== "boolean") {
    addProblem(problems, "accounting.accountantTools", "accountantTools must be true or false");
  }
  return problems;
}
