import { setRequestLocale } from "next-intl/server";
import { PayablesAgingView } from "@/components/payables/payables-aging";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { businessDay } from "@/lib/dates/business-time";
import { payablesAging, payablesAsOfDay } from "@/lib/payables/statements";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Accounting → Payables: what is owed to each supplier by days past due, and the unpaid expenses; the viewer's branches.
 * `?asOf=` (Money review gap 4): as the documents stood at the end of a past day; a day in the future or not a day reads
 * today. Someone who pays suppliers (`purchasing.pay`) pays them from here, one or several at once (gap 3).
 */
export default async function PayablesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["accounting.view", "purchasing.pay"]);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const location = /^[0-9a-f]{24}$/i.test(one(search.location)) ? one(search.location) : "";
  const asOf = await payablesAsOfDay(one(search.asOf)).catch(() => null);
  const today = businessDay(new Date(), (await accountingContext()).timezone);
  const canPay = hasPermission(viewer.permissions, "purchasing.pay");
  const [aging, locations, payOptions] = await Promise.all([
    payablesAging(viewer, { locationId: location || null, asOfDay: asOf }),
    visibleBranches(viewer.scope),
    canPay ? purchasingFormOptions(purchasingViewerOf(session.user)) : Promise.resolve(null),
  ]);
  // Keyed by the branch and the day, so going back or forward resets the pickers to what is shown.
  return (
    <PayablesAgingView
      key={`${location}:${asOf ?? ""}`}
      aging={aging}
      locations={locations}
      location={location}
      asOf={asOf ?? ""}
      today={today}
      canImportOpening={hasPermission(viewer.permissions, "accounting.journal")}
      pay={payOptions ? { branches: payOptions.branches } : null}
    />
  );
}
