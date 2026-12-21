import { useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError } from "@/lib/api/client";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { defaultExpenseCategoryOf, type DefaultExpenseCategoryKey } from "@/lib/expenses/expense-category-defaults";
import { RECURRING_INTERVALS, type RecurringInterval } from "@/lib/expenses/recurring-schedule";
import type { ExpenseListRow, ExpenseView } from "@/lib/expenses/expenses";

export type { ExpenseListRow, ExpenseView };

/** The expense routes. */
export const EXPENSES_API = "/api/accounting/expenses";
export const EXPENSE_FORM_OPTIONS_API = "/api/accounting/expenses/form-options";
export const EXPENSE_CATEGORIES_API = "/api/accounting/expenses/categories";

/** The list's tabs, as the `view` query param carries them. */
export const EXPENSE_VIEWS = ["all", "unpaid", "templates", "void"] as const;
export type ExpenseListView = (typeof EXPENSE_VIEWS)[number];

export const INTERVALS: readonly RecurringInterval[] = RECURRING_INTERVALS;

/** How many copies the daily job makes per template per run. */
export const COPIES_PER_RUN = 12;

/** A category an expense may name: an expense account (`GET …/expenses/categories`). */
export interface ExpenseCategoryOption {
  id: string;
  code: string;
  name: string;
  subtype: string;
  parentId: string | null;
  systemKey: SystemAccountKey | null;
  isActive: boolean;
}

/** A cash or bank account (or cash in transit) an expense may be paid from. */
export interface MoneyAccountOption {
  id: string;
  code: string;
  name: string;
  subtype: string;
  systemKey: SystemAccountKey | null;
}

/** What the expense form offers (`GET …/expenses/form-options`). */
export interface ExpenseFormOptions {
  categories: ExpenseCategoryOption[];
  accounts: MoneyAccountOption[];
  branches: Array<{ _id: string; name: string }>;
  currency: string;
  timezone: string;
  /** A head office cost (no branch) is the whole business's: only someone who sees every branch records one. */
  headOffice: boolean;
  canAddCategory: boolean;
  /** Money review gap 1: may change a recorded expense's money (date, amount, category, branch, paid from). */
  canReverse: boolean;
  /** G13: the tax groups the tax inside an expense may be worked from (none: the field is not offered). */
  taxGroups?: Array<{ id: string; name: string; rate: number }>;
}

/** A copy the repeating schedule made, rather than one somebody typed. */
export const isGeneratedCopy = (expense: Pick<ExpenseView, "recurring">) => Boolean(expense.recurring?.templateId);

/** Someone saved the expense since it was read: the write named an old version (a short cash account is its own 409). */
export const isVersionConflict = (error: unknown) => error instanceof ApiClientError && error.status === 409 && error.code !== "CASH_SHORT";

/** One Idempotency-Key per submit attempt (kept while the same form retries). */
export function newRequestKey(prefix: string): string {
  return `${prefix}-${generateId()}`;
}

/** A business day ("YYYY-MM-DD") for a sentence, read in UTC so it never slips by a day. */
export function formatDay(day: string, locale?: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString(locale, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}

/**
 * The words the expense screens share: a category's name (a default the
 * business has not renamed reads in the viewer's language, bank charges
 * too), an account's label, and how often a template repeats.
 */
export function useExpenseLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { accountName } = useAccountingLabels();

  const defaults = useMemo<Record<DefaultExpenseCategoryKey, string>>(
    () => ({
      premises: tSafe("expenses.categories.premises", "Rent & utilities"),
      people: tSafe("expenses.categories.people", "Salaries & wages"),
      marketing: tSafe("expenses.categories.marketing", "Marketing & advertising"),
      software: tSafe("expenses.categories.software", "Software & subscriptions"),
      shipping_supplies: tSafe("expenses.categories.shipping_supplies", "Packaging & delivery"),
      professional: tSafe("expenses.categories.professional", "Professional services"),
      equipment: tSafe("expenses.categories.equipment", "Equipment & repairs"),
      travel: tSafe("expenses.categories.travel", "Travel & meals"),
      taxes: tSafe("expenses.categories.taxes", "Taxes & licences"),
      other: tSafe("expenses.categories.other", "Other expenses"),
    }),
    [tSafe],
  );

  const intervals = useMemo<Record<RecurringInterval, string>>(
    () => ({
      weekly: tSafe("expenses.intervals.weekly", "Every week"),
      monthly: tSafe("expenses.intervals.monthly", "Every month"),
      quarterly: tSafe("expenses.intervals.quarterly", "Every quarter"),
      yearly: tSafe("expenses.intervals.yearly", "Every year"),
    }),
    [tSafe],
  );

  const categoryName = useCallback(
    (category: { name: string; systemKey?: SystemAccountKey | null }) => {
      if (category.systemKey) return accountName(category);
      const entry = defaultExpenseCategoryOf({ name: category.name });
      return entry ? defaults[entry.key] : category.name;
    },
    [accountName, defaults],
  );

  /** What the category search matches besides the shown name: its code, the default's English name and keywords. */
  const categoryKeywords = useCallback((category: { code: string; name: string; systemKey?: SystemAccountKey | null }) => {
    const entry = category.systemKey ? null : defaultExpenseCategoryOf({ name: category.name });
    return [category.code, category.name, entry?.keywords].filter(Boolean).join(" ");
  }, []);

  const accountLabel = useCallback(
    (account: { code: string; name: string; systemKey?: SystemAccountKey | null }) =>
      account.code ? `${account.code} · ${accountName(account)}` : accountName(account),
    [accountName],
  );

  const intervalLabel = useCallback((interval: RecurringInterval | null | undefined) => intervals[interval ?? "monthly"], [intervals]);

  return { tSafe, categoryName, categoryKeywords, accountLabel, intervalLabel };
}
