import { setRequestLocale } from "next-intl/server";
import { CashFlowView } from "@/components/accounting/statements/cash-flow-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { cashFlow } from "@/lib/accounting/statements/cash-flow";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { pageLocation, pagePeriod, pageView, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Cash flow, this month by default. */
export default async function CashFlowPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const view = pageView(search, STATEMENT_VIEW_OPTIONS.cashFlow);
  const [flow, locations] = await Promise.all([
    cashFlow(viewer.scope, { from: period.from, to: period.to, locationId: location || null, view }),
    visibleBranches(viewer.scope),
  ]);
  // What is shown: a month view over too long a period reads as the total.
  const query = { period: period.key, from: period.from, to: period.to, location, view: flow.layout.view };
  // Keyed by the query, so going back or forward resets the pickers to what is shown.
  return (
    <CashFlowView
      key={JSON.stringify(query)}
      flow={flow}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
