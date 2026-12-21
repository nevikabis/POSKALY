import { setRequestLocale } from "next-intl/server";
import { ExpensesView } from "@/components/accounting/statements/expenses-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { expensesByCategory } from "@/lib/accounting/statements/statements";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { pageFlag, pageLocation, pagePeriod, pageView, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Expenses by category, this month by default. */
export default async function ExpensesReportPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const costOfSales = pageFlag(search, "costOfSales");
  const view = pageView(search, STATEMENT_VIEW_OPTIONS.expenses);
  const [report, locations] = await Promise.all([
    expensesByCategory(viewer.scope, { from: period.from, to: period.to, locationId: location || null, view, includeCostOfSales: costOfSales }),
    visibleBranches(viewer.scope),
  ]);
  // What is shown: a view the period or the branch cannot take reads as the total.
  const query = { period: period.key, from: period.from, to: period.to, location, view: report.layout.view, costOfSales };
  return (
    <ExpensesView
      key={JSON.stringify(query)}
      report={report}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
