import { setRequestLocale } from "next-intl/server";
import { ChartOfAccounts } from "@/components/accounting/chart-of-accounts";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf, canManageAccounts } from "@/lib/accounting/accounting-actor";
import { listChart } from "@/lib/accounting/chart";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Accounting → Chart of accounts. */
export default async function AccountsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  return <ChartOfAccounts accounts={await listChart(viewer)} canManage={canManageAccounts(viewer)} />;
}
