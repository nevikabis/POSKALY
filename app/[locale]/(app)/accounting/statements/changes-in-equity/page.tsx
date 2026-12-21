import { setRequestLocale } from "next-intl/server";
import { ChangesInEquityView } from "@/components/accounting/statements/changes-in-equity-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { changesInEquity } from "@/lib/accounting/statements/changes-in-equity";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { pageLocation, pagePeriod, pageView, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Changes in equity, this month by default. */
export default async function ChangesInEquityPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const view = pageView(search, STATEMENT_VIEW_OPTIONS.changesInEquity);
  const [equity, locations] = await Promise.all([
    changesInEquity(viewer.scope, { from: period.from, to: period.to, locationId: location || null, view }),
    visibleBranches(viewer.scope),
  ]);
  // What is shown: a month view over too long a period reads as the total.
  const query = { period: period.key, from: period.from, to: period.to, location, view: equity.layout.view };
  // Keyed by the query, so going back or forward resets the pickers to what is shown.
  return (
    <ChangesInEquityView
      key={JSON.stringify(query)}
      equity={equity}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
