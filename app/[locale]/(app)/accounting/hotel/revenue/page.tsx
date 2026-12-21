import { setRequestLocale } from "next-intl/server";
import { HotelMoneyReport } from "@/components/accounting/hotel/hotel-money-report";
import { requirePermission } from "@/lib/access/page-guard";
import { reportEntry } from "@/lib/reports/report-catalog";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Posmic D-844: Money → Hotel money → Room and other revenue (the `hotel-revenue-split` report). */
export default async function Page({ params, searchParams }: PageProps) {
  const [{ locale }, search] = await Promise.all([params, searchParams]);
  setRequestLocale(locale);
  const session = await requirePermission(locale, reportEntry("hotel-revenue-split").permission);
  return <HotelMoneyReport locale={locale} session={session} report="hotel-revenue-split" searchParams={search} />;
}
