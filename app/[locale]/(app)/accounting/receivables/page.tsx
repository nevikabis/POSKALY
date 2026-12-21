import { setRequestLocale } from "next-intl/server";
import { ReceivablesAgingView } from "@/components/receivables/receivables-aging";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { receivablesPageData } from "@/lib/accounting/page-data";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { CUSTOMER_SEND_PERMISSIONS } from "@/lib/receivables/customer-send-rules";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Accounting → Receivables: customers' open dues by days past their due day, with their advances, at the
 * viewer's branches (or one), as of today or a past day (`asOf`, Money review C2 item 1; a later day reads today).
 */
export default async function ReceivablesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, [...STATEMENT_PERMISSIONS.receivablesAging]);
  const viewer = accountingViewerOf(session.user);
  const search = await searchParams;
  const requested = one(search.location);
  const location = /^[0-9a-f]{24}$/i.test(requested) ? requested : "";
  const asked = one(search.asOf);
  const { timezone } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const asOf = isDay(asked) && asked < today ? asked : "";
  const { aging, locations, delivery } = await receivablesPageData(viewer, { locationId: location || null, asOfDay: asOf || null });
  return (
    <ReceivablesAgingView
      // Keyed by the branch and the day, so going back or forward resets the filters to what is shown.
      key={`${location}|${asOf}`}
      aging={aging}
      locations={locations}
      location={location}
      today={today}
      canReceive={hasPermission(viewer.permissions, "sales.receipt")}
      canImportOpening={hasPermission(viewer.permissions, "accounting.journal")}
      canSend={hasPermission(viewer.permissions, [...CUSTOMER_SEND_PERMISSIONS])}
      delivery={delivery}
    />
  );
}
