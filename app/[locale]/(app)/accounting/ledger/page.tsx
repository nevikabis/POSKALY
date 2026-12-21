import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { GeneralLedgerView } from "@/components/accounting/general-ledger";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { activeAccounts } from "@/lib/accounting/chart";
import { generalLedger, monthStartOf } from "@/lib/accounting/journal-read";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Accounting → General ledger: one account's lines, this month by default. */
export default async function LedgerPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const { timezone } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const account = /^[0-9a-f]{24}$/i.test(one(search.account)) ? one(search.account) : "";
  const to = isDay(one(search.to)) ? one(search.to) : today;
  const from = isDay(one(search.from)) ? one(search.from) : search.to ? "" : monthStartOf(today);
  const location = /^[0-9a-f]{24}$/i.test(one(search.location)) ? one(search.location) : "";
  const page = Math.max(1, Number.parseInt(one(search.page), 10) || 1);

  const [accounts, locations, ledger] = await Promise.all([
    activeAccounts({ includeInactive: true }),
    visibleBranches(viewer.scope),
    account
      ? generalLedger({ account, from: from || undefined, to, location: location || undefined, page, limit: 100 }, viewer).catch((error: unknown) => {
          if (error instanceof NotFoundError) notFound();
          throw error;
        })
      : null,
  ]);
  const query = { account, from, to, location };
  // Keyed by the query, so going back or forward resets the pickers to what is shown.
  return <GeneralLedgerView key={JSON.stringify(query)} accounts={accounts} locations={locations} ledger={ledger} query={query} today={today} />;
}
