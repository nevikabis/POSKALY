import "server-only";

import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { byBytes } from "@/lib/access/pg-helpers";
import { systemAccount } from "@/lib/accounting/accounts";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/expenses/expense-category-defaults";
import { expenseCategories, expenseCategoryFilter, type ExpenseCategoryOption } from "@/lib/expenses/expense-categories";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { PayItemSection } from "@/lib/hr/hr-values";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The accounts pay lands in (docs/HRM_PLAN.md §4.7): an earning and the
 * business's own contribution are costs, booked to an expense account (each
 * line's own, else Settings → HR "Salary expense account", else the
 * "Salaries & wages" category); a deduction is money kept back for someone
 * else, a liability (the line's own, else `payroll_liabilities`).
 */

export interface PayAccountOption {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
}

export interface PayAccountOptions {
  /** Where an earning or a contribution may be booked: the expense categories. */
  expense: PayAccountOption[];
  /** Where a deduction may be held: the liability accounts a person keeps, and Payroll deductions payable. */
  liability: PayAccountOption[];
  /** The expense account pay goes to when a line names none (Settings → HR, else "Salaries & wages"). */
  defaultExpenseAccountId: string | null;
  /** Where a deduction goes when its line names none. */
  defaultLiabilityAccountId: string;
}

const SALARIES = DEFAULT_EXPENSE_CATEGORIES.find((entry) => entry.key === "people")!;

/**
 * The system liabilities pay may be held in and paid out of: Payroll deductions payable, and (HRM2 §4.1) Income tax
 * withheld while Settings → HR → Income tax is on, and Provident fund payable while the provident fund is on.
 */
async function heldSystemLiabilities(settings?: { hr?: unknown }): Promise<SystemAccountKey[]> {
  const hr = (settings ?? (await getSettingsLean())).hr;
  return [
    "payroll_liabilities",
    ...(hrFeatureOn(hr, "tax") ? (["income_tax_payable"] as const) : []),
    ...(hrFeatureOn(hr, "pf") ? (["provident_fund_payable"] as const) : []),
  ];
}

/** A liability a deduction may be held in: one a person keeps, or one of pay's own (never another rule's). */
function liabilityFilter(systemKeys: readonly SystemAccountKey[]) {
  return and(eq(ledgerAccounts.type, "liability"), or(ne(ledgerAccounts.isSystem, true), inArray(ledgerAccounts.systemKey, [...systemKeys])));
}

const optionOf = (row: Pick<ExpenseCategoryOption, "id" | "code" | "name" | "systemKey">): PayAccountOption => ({
  id: row.id,
  code: row.code,
  name: row.name,
  systemKey: row.systemKey ?? null,
});

/**
 * The expense account pay goes to when a line names none: Settings → HR's
 * when it is still an active expense category, else the "Salaries & wages"
 * category (by its name, else its first code), else none.
 */
export async function defaultSalaryExpenseAccountId(settings?: { hr?: unknown }): Promise<string | null> {
  const chosen = normalizeHrSettings((settings ?? (await getSettingsLean())).hr).salaryExpenseAccountId;
  const categories = await expenseCategories();
  if (chosen && categories.some((category) => category.id === chosen)) return chosen;
  return (categories.find((category) => category.name === SALARIES.name) ?? categories.find((category) => category.code === SALARIES.code))?.id ?? null;
}

export async function payAccountOptions(): Promise<PayAccountOptions> {
  // The system accounts first: on a new chart that call makes them, and the liabilities read below must see them.
  const [systemKeys, payrollLiabilities] = await Promise.all([heldSystemLiabilities(), systemAccount("payroll_liabilities")]);
  const [expense, liabilityRows, defaultExpenseAccountId] = await Promise.all([
    expenseCategories(),
    getDb()
      .select()
      .from(ledgerAccounts)
      .where(and(liabilityFilter(systemKeys), eq(ledgerAccounts.isActive, true)))
      .orderBy(asc(byBytes(ledgerAccounts.code))),
    defaultSalaryExpenseAccountId(),
  ]);
  return {
    expense: expense.map(optionOf),
    liability: liabilityRows.map((row) => optionOf({ id: row._id, code: row.code, name: row.name, systemKey: row.systemKey ?? null })),
    defaultExpenseAccountId,
    defaultLiabilityAccountId: payrollLiabilities.id,
  };
}

/** The account a pay line names, checked for its section: an active expense category, or an active liability for a deduction. */
export async function requirePayLineAccount(section: PayItemSection, id: string | null | undefined, field = "accountId"): Promise<string | null> {
  if (!id) return null;
  const filter = section === "deduction" ? liabilityFilter(await heldSystemLiabilities()) : expenseCategoryFilter();
  const [row] = isValidId(id) ? await getDb().select().from(ledgerAccounts).where(and(eq(ledgerAccounts._id, id), filter)).limit(1) : [];
  if (!row) throw new ValidationError({ [field]: [section === "deduction" ? "Choose a liability account" : "Choose an expense account"] });
  if (row.isActive === false) throw new ValidationError({ [field]: [`${row.name} is switched off`] });
  return row._id;
}
