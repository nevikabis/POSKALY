import { setRequestLocale } from "next-intl/server";
import { CashBookView } from "@/components/accounting/statements/cash-book-view";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { cashBook } from "@/lib/accounting/statements/cash-book";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { one, pageLocation, pagePeriod, type SearchParams } from "@/lib/accounting/statements/statement-page";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/** Accounting → Statements → Cash book, this month by default; `?account=` opens one account's book. */
export default async function CashBookPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, STATEMENT_PERMISSIONS.statements);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const ctx = await statementContext();
  const period = pagePeriod(search, ctx);
  const location = pageLocation(search);
  const account = /^[0-9a-f]{24}$/i.test(one(search.account)) ? one(search.account) : "";
  const page = Math.max(1, Number.parseInt(one(search.page), 10) || 1);
  const [book, locations] = await Promise.all([
    cashBook(viewer.scope, { from: period.from, to: period.to, locationId: location || null, accountId: account || null, page, limit: 100 }),
    visibleBranches(viewer.scope),
  ]);
  const query = { period: period.key, from: period.from, to: period.to, location, account, page };
  return (
    <CashBookView
      key={JSON.stringify(query)}
      book={book}
      locations={locations}
      query={query}
      clock={{ today: ctx.today, fiscalYearStart: ctx.fiscalYearStart }}
    />
  );
}
