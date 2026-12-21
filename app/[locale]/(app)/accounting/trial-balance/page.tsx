import { setRequestLocale } from "next-intl/server";
import { TrialBalanceView } from "@/components/accounting/trial-balance-view";
import { requirePermission } from "@/lib/access/page-guard";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { accountingViewerOf, seesWholeBusiness } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { trialBalance } from "@/lib/accounting/trial-balance";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Accounting → Trial balance, as of today by default. */
export default async function TrialBalancePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const { timezone } = await accountingContext();
  const asOf = isDay(one(search.asOf)) ? one(search.asOf) : businessDay(new Date(), timezone);
  const location = /^[0-9a-f]{24}$/i.test(one(search.location)) ? one(search.location) : "";
  const byLocation = one(search.byLocation) === "1";
  const [tb, locations] = await Promise.all([
    trialBalance(viewer.scope, { asOf, locationId: location || null, byLocation }),
    visibleBranches(viewer.scope),
  ]);
  const query = { asOf, location, byLocation };
  // Keyed by the query, so going back or forward resets the pickers to what is shown.
  return <TrialBalanceView key={JSON.stringify(query)} trialBalance={tb} locations={locations} query={query} wholeBusiness={seesWholeBusiness(viewer)} />;
}
