import { setRequestLocale } from "next-intl/server";
import { ProfitAndLossView } from "@/components/accounting/statements/profit-and-loss-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { profitAndLoss } from "@/lib/accounting/statements/statements";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { pageLocation, pagePeriod, pageView, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Profit and loss, this month by default. */
export default async function ProfitAndLossPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const view = pageView(search, STATEMENT_VIEW_OPTIONS.profitAndLoss);
  const [pl, locations] = await Promise.all([
    profitAndLoss(viewer.scope, { from: period.from, to: period.to, locationId: location || null, view }),
    visibleBranches(viewer.scope),
  ]);
  // What is shown: a view the period or the branch cannot take reads as the total.
  const query = { period: period.key, from: period.from, to: period.to, location, view: pl.layout.view };
  // Keyed by the query, so going back or forward resets the pickers to what is shown.
  return (
    <ProfitAndLossView
      key={JSON.stringify(query)}
      pl={pl}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
