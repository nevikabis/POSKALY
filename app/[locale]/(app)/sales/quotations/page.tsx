import { setRequestLocale } from "next-intl/server";
import { QuotationsOff } from "@/components/sales/quotations/quotation-page-shell";
import { QuotationsTable } from "@/components/sales/quotations/quotations-table";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { quotationListPageData } from "@/lib/sales/quotations/quotation-page-data";
import { quotationsOn } from "@/lib/sales/quotations/quotation-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Sales → Quotations (`quotations.view`, docs/QUOTATION_PLAN.md §4.7): the
 * quotations at the viewer's branches. Switched off in Settings → Quotations,
 * the menu hides it and a link to it says why.
 */
export default async function QuotationsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "quotations.view");
  if (!(await quotationsOn())) {
    return <QuotationsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.quotations")} />;
  }
  const search = await searchParams;
  // Opened without a branch, the list opens at the working branch (as the other lists).
  await openAtWorkingBranch(search, session.user);
  const { list, branches, now } = await quotationListPageData(session.user, search);
  return (
    <QuotationsTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      branches={branches}
      now={now}
      canCreate={hasPermission(session.user.permissions, "quotations.create")}
    />
  );
}
