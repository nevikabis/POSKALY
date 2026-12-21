import { setRequestLocale } from "next-intl/server";
import { HotelMoneyReport } from "@/components/accounting/hotel/hotel-money-report";
import { requirePermission } from "@/lib/access/page-guard";
import { reportEntry } from "@/lib/reports/report-catalog";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Posmic D-844 (aeb7b0637): Money → Hotel money → The folios, bills and guest ledger against the books (the `hotel-folio-reconciliation` report). */
export default async function Page({ params, searchParams }: PageProps) {
  const [{ locale }, search] = await Promise.all([params, searchParams]);
  setRequestLocale(locale);
  const session = await requirePermission(locale, reportEntry("hotel-folio-reconciliation").permission);
  return <HotelMoneyReport locale={locale} session={session} report="hotel-folio-reconciliation" searchParams={search} />;
}
