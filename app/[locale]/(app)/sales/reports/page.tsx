import { setRequestLocale } from "next-intl/server";
import { POSReports } from "@/components/pos/pos-reports";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { SALES_HISTORY_PERMISSIONS } from "@/lib/pos/pos-reports";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Sales → Till reports (`reports.sales`, or `reports.sales_own` for the viewer's own figures): by cashier, register, branch, tender, and the sessions of the period.
 * The period, branch, register and cashier come from the URL (lib/pos/sales-history-query.ts), so a link opens the same view.
 */
export default async function PosReportsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, SALES_HISTORY_PERMISSIONS);
  // G7: opened without a branch, the reports open at the working branch.
  await openAtWorkingBranch(await searchParams, session.user, "locationId");
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") search.set(key, value);
  }
  return <POSReports initialSearch={search.toString()} />;
}
