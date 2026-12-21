import { setRequestLocale } from "next-intl/server";
import { BalanceSheetView } from "@/components/accounting/statements/balance-sheet-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { balanceSheet } from "@/lib/accounting/statements/statements";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { resolveAsOf } from "@/lib/accounting/statements/statement-period";
import { one, pageLocation, pageView, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Balance sheet, as of today by default. */
export default async function BalanceSheetPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const { key, asOf } = resolveAsOf({ asOf: one(search.asOf), preset: one(search.preset) }, ctx.today, ctx.fiscalYearStart);
  const location = pageLocation(search);
  const view = pageView(search, STATEMENT_VIEW_OPTIONS.balanceSheet);
  const [bs, locations] = await Promise.all([
    balanceSheet(viewer.scope, { asOf, locationId: location || null, view }),
    visibleBranches(viewer.scope),
  ]);
  const query = { preset: key, asOf, location, view: bs.layout.view };
  return <BalanceSheetView key={JSON.stringify(query)} bs={bs} locations={locations} query={query} />;
}
