import "server-only";

import { and, asc, eq, inArray, ne, or, type SQL } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { byBytes } from "@/lib/access/pg-helpers";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { nextFreeCode, systemAccount } from "@/lib/accounting/accounts";
import { idOf } from "@/lib/accounting/books-db";
import { accountRecordOf, type AccountRecord } from "@/lib/accounting/books-records";
import { createAccount, type AccountView } from "@/lib/accounting/chart";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { ensureExpenseCategories } from "@/lib/expenses/expense-category-seed";

export { ensureExpenseCategories };

/**
 * Expense categories are expense accounts (G2): the custom accounts of the
 * chart kept for costs (subtype operating or other expense; the defaults
 * under the system `operating_expense` account), and the system
 * `bank_charges`. An expense debits its category; G3's expense-by-category
 * report and the P&L read the accounts, so a category added in the chart is
 * a category everywhere at once.
 *
 * The rule-owned expense accounts (cost of goods, loyalty, goodwill, over and
 * short, rounding, price variance, and `operating_expense` itself, where bill
 * charges land) are not offered: an expense entered there would read as
 * something the system booked.
 */

export interface ExpenseCategoryOption {
  id: string;
  code: string;
  name: string;
  subtype: string;
  parentId: string | null;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
}

const OFFERED_SYSTEM_KEYS: readonly SystemAccountKey[] = ["bank_charges"];

/** The condition on `ledger_accounts` of the accounts an expense may debit. */
export function expenseCategoryFilter(): SQL {
  return and(
    eq(ledgerAccounts.type, "expense"),
    or(
      and(ne(ledgerAccounts.isSystem, true), inArray(ledgerAccounts.subtype, ["operating_expense", "other_expense"])),
      inArray(ledgerAccounts.systemKey, [...OFFERED_SYSTEM_KEYS]),
    ),
  )!;
}

/** The categories an expense may name, by code (the expense form; the list's filter offers inactive ones too). */
export async function expenseCategories({ includeInactive = false }: { includeInactive?: boolean } = {}): Promise<ExpenseCategoryOption[]> {
  await ensureExpenseCategories();
  const rows = await getDb()
    .select()
    .from(ledgerAccounts)
    .where(and(expenseCategoryFilter(), includeInactive ? undefined : eq(ledgerAccounts.isActive, true)))
    .orderBy(asc(byBytes(ledgerAccounts.code)));
  return rows.map((row) => ({
    id: row._id,
    code: row.code,
    name: row.name,
    subtype: row.subtype,
    parentId: row.parentId ?? null,
    systemKey: row.systemKey ?? null,
    isActive: row.isActive !== false,
  }));
}

/** The category an expense names, checked: an active account an expense may debit. */
export async function requireExpenseCategory(id: string, field = "categoryAccountId"): Promise<AccountRecord> {
  const [row] = isValidId(id)
    ? await getDb().select().from(ledgerAccounts).where(and(eq(ledgerAccounts._id, idOf(id)), expenseCategoryFilter())).limit(1)
    : [];
  if (!row) throw new ValidationError({ [field]: ["Choose a category"] });
  const account = accountRecordOf(row);
  if (account.isActive === false) throw new ValidationError({ [field]: [`${account.name} is switched off`] });
  return account;
}

/**
 * A new category from the expense screen: an expense account under
 * `operating_expense`, at the next free code after the last category. The
 * chart's own rules apply (G1's `createAccount`: the whole business only).
 */
export async function createExpenseCategory(input: { name: string; code?: string | null }, actor: AccountingActor): Promise<AccountView> {
  await ensureExpenseCategories();
  const parent = await systemAccount("operating_expense");
  let code = input.code?.trim();
  if (!code) {
    const rows = await getDb().select({ code: ledgerAccounts.code }).from(ledgerAccounts);
    const taken = new Set(rows.map((row) => row.code));
    const last = rows
      .map((row) => row.code)
      .filter((value) => /^6\d{3}$/.test(value) && value < "6100")
      .sort()
      .pop();
    code = nextFreeCode(last ?? "6000", taken);
  }
  return createAccount({ code, name: input.name, type: "expense", subtype: "operating_expense", parentId: parent.id }, actor);
}
