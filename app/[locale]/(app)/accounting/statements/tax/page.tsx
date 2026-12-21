import { setRequestLocale } from "next-intl/server";
import { TaxReportView } from "@/components/accounting/statements/tax-report-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { taxReport } from "@/lib/accounting/statements/tax-report";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { pageLocation, pagePeriod, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Tax report, this month by default. */
export default async function TaxReportPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.taxReport);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const [report, locations] = await Promise.all([
    taxReport(viewer.scope, { from: period.from, to: period.to, locationId: location || null }),
    visibleBranches(viewer.scope),
  ]);
  const query = { period: period.key, from: period.from, to: period.to, location };
  return (
    <TaxReportView
      key={JSON.stringify(query)}
      report={report}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
