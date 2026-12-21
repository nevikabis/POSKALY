import "server-only";

import { desc, eq, inArray } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { fiscalPeriods, journals, ledgerAccounts, locations } from "@/lib/pg/schema";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { idsOf } from "@/lib/accounting/books-db";
import { accountingContextOf } from "@/lib/accounting/accounting-context";
import { ACCOUNTING_TENDER_KEYS, normalizeAccountingSettings } from "@/lib/settings/sections/accounting";
import type { BooksSettingsLocks } from "@/lib/settings/sections/general";

/**
 * Settings → Accounting's save, checked against the chart: every account it
 * names exists and is active, a branch's cash is a cash account, the default
 * bank a bank account, a tender's account a cash or bank account; every
 * branch exists. The shape was already checked by `accountingProblems`.
 */
export async function assertAccountingMapping(raw: unknown): Promise<void> {
  const settings = normalizeAccountingSettings(raw);
  const ids = new Set<string>();
  for (const entry of settings.branchCashAccounts) ids.add(entry.accountId);
  if (settings.defaultBankAccountId) ids.add(settings.defaultBankAccountId);
  for (const key of ACCOUNTING_TENDER_KEYS) if (settings.tenderAccounts[key]) ids.add(settings.tenderAccounts[key]!);
  const wanted = idsOf([...ids]);
  const accounts = wanted.length ? await getDb().select().from(ledgerAccounts).where(inArray(ledgerAccounts._id, wanted)) : [];
  const byId = new Map(accounts.map((account) => [account._id, account]));
  const problems: Record<string, string[]> = {};
  const check = (field: string, id: string | null, subtypes: string[]) => {
    if (!id) return;
    const account = byId.get(id);
    if (!account) (problems[field] ??= []).push("That account no longer exists");
    else if (account.isActive === false) (problems[field] ??= []).push(`Account ${account.code} is deactivated`);
    else if (!subtypes.includes(account.subtype)) (problems[field] ??= []).push(`Account ${account.code} is not a ${subtypes.join(" or ")} account`);
  };
  settings.branchCashAccounts.forEach((entry, index) => check(`accounting.branchCashAccounts.${index}`, entry.accountId, ["cash"]));
  check("accounting.defaultBankAccountId", settings.defaultBankAccountId, ["bank"]);
  for (const key of ACCOUNTING_TENDER_KEYS) check(`accounting.tenderAccounts.${key}`, settings.tenderAccounts[key], ["cash", "bank"]);

  const branchIds = idsOf(settings.branchCashAccounts.map((entry) => entry.locationId));
  if (settings.branchCashAccounts.length > 0) {
    const found = new Set(
      branchIds.length ? (await getDb().select({ _id: locations._id }).from(locations).where(inArray(locations._id, branchIds))).map((row) => row._id) : [],
    );
    settings.branchCashAccounts.forEach((entry, index) => {
      if (!found.has(entry.locationId)) (problems[`accounting.branchCashAccounts.${index}`] ??= []).push("That branch no longer exists");
    });
  }
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

type BooksGeneral = Partial<Pick<ISettingsData["general"], "defaultCurrency" | "timezone">> | null | undefined;

/**
 * Settings → General's base currency and time zone, once the books depend on
 * them (D-E15, PLAN §3.4).
 *
 * - Every journal is kept in the one base currency and no report converts, so
 *   a new currency would be added to the old as the same money. It is fixed
 *   from the first journal.
 * - Every journal's business day is read in the time zone, and a close is the
 *   line under a month in it. Moved after a close, a journal posted after the
 *   line can file under a day of the closed month. It is fixed while a month
 *   is closed.
 *
 * Install and the demo set both before anything posts.
 */
export async function assertBooksSettingsChange(before: BooksGeneral, after: BooksGeneral): Promise<void> {
  const was = accountingContextOf({ general: (before ?? {}) as ISettingsData["general"] });
  const next = accountingContextOf({ general: (after ?? {}) as ISettingsData["general"] });
  const problems: Record<string, string[]> = {};
  if (was.currency !== next.currency && (await anyJournal())) {
    problems.defaultCurrency = [`The books already hold journals in ${was.currency}: the currency can no longer change`];
  }
  if (was.timezone !== next.timezone) {
    const closed = await lastClosedPeriod();
    if (closed) {
      problems.timezone = [`The books are closed through ${closed.label} in ${was.timezone} time: the time zone can no longer change`];
    }
  }
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

async function lastClosedPeriod(): Promise<{ label: string } | null> {
  const [row] = await getDb()
    .select({ label: fiscalPeriods.label })
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.status, "closed"))
    .orderBy(desc(fiscalPeriods.to))
    .limit(1);
  return row ?? null;
}

/** Whether any journal is on the books. */
async function anyJournal(): Promise<boolean> {
  const [row] = await getDb().select({ id: journals._id }).from(journals).limit(1);
  return Boolean(row);
}

/**
 * The same two facts `assertBooksSettingsChange` refuses on, read up front so
 * Settings → General can show the currency and the time zone locked, with
 * the reason, instead of letting a save find out.
 */
export async function booksSettingsLocks(general: BooksGeneral): Promise<BooksSettingsLocks> {
  const current = accountingContextOf({ general: (general ?? {}) as ISettingsData["general"] });
  const [journal, closed] = await Promise.all([anyJournal(), lastClosedPeriod()]);
  const locks: BooksSettingsLocks = {};
  if (journal) locks.currency = { currency: current.currency };
  if (closed) locks.timezone = { closedThrough: closed.label, timezone: current.timezone };
  return locks;
}
