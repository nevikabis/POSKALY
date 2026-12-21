import { setRequestLocale } from "next-intl/server";
import { ExpensesContent } from "@/components/expenses/expenses-content";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { getClosedThrough } from "@/lib/accounting/journal";
import { ExpenseListQuerySchema } from "@/lib/accounting/money-schemas";
import { businessDay } from "@/lib/dates/business-time";
import { expenseCategories } from "@/lib/expenses/expense-categories";
import { expenseListQueryOf, listExpenses } from "@/lib/expenses/expenses";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Accounting → Expenses: the costs the business records by hand, newest
 * first, in the viewer's branches. The tab (`view`) is the live expenses,
 * the bills still owed, the repeating templates or the void ones; the date
 * filter counts the business's own days.
 */
export default async function ExpensesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["accounting.expenses", "accounting.view"]);
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = accountingViewerOf(session.user);
  const raw = await searchParams;
  const query = parsePageQuery(raw, ExpenseListQuerySchema);
  const now = new Date();
  const [{ timezone }, closedThrough] = await Promise.all([accountingContext(), getClosedThrough()]);
  // The same query the export (Money review gap 3) resolves, so the file is this list.
  const { query: listQuery, view } = expenseListQueryOf(
    { ...query, view: typeof raw.view === "string" ? raw.view : null, date: typeof raw.date === "string" ? raw.date : null },
    { page: query.page, limit: query.limit, now, timezone },
  );
  const [list, owed, categories, branches] = await Promise.all([
    listExpenses(listQuery, viewer),
    // Bills still owed across all time, whatever the filter: the banner over the list.
    listExpenses({ page: 1, limit: 1, status: "active", payment: "unpaid" }, viewer),
    expenseCategories({ includeInactive: true }),
    visibleBranches(viewer.scope),
  ]);

  return (
    <ExpensesContent
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      sum={list.sum}
      view={view}
      outstanding={{ amount: owed.sum, count: owed.total }}
      categories={categories}
      branches={branches}
      timezone={timezone}
      closedThrough={closedThrough ? businessDay(closedThrough, timezone) : null}
      canWrite={hasPermission(session.user.permissions, "accounting.expenses")}
      canReverse={hasPermission(session.user.permissions, "accounting.reverse")}
      now={now.toISOString()}
    />
  );
}
