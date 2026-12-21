import { setRequestLocale } from "next-intl/server";
import { ReturnsDataTable } from "@/components/sales/returns-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { returnsPageData } from "@/lib/sales/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Sales → Returns (`sales.view`). */
export default async function ReturnsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  const { list, branches, cashiers, now, timezone } = await returnsPageData(session.user, await searchParams);
  return (
    <ReturnsDataTable
      data={list.rows}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: Math.max(1, Math.ceil(list.total / list.limit)) }}
      branches={branches}
      cashiers={cashiers}
      now={now.toISOString()}
      timeZone={timezone}
    />
  );
}
