import { setRequestLocale } from "next-intl/server";
import { SalesDataTable } from "@/components/sales/sales-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { salesPageData } from "@/lib/sales/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Sales → All sales: every channel's sales inside the viewer's branches (`sales.view`). */
export default async function SalesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const { list, branches, registers, cashiers, customers, now, timezone } = await salesPageData(session.user, await searchParams);
  return (
    <SalesDataTable
      data={list.rows}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: Math.max(1, Math.ceil(list.total / list.limit)) }}
      branches={branches}
      registers={registers}
      cashiers={cashiers}
      customers={customers}
      can={{ create: hasPermission(session.user.permissions, "sales.create") }}
      now={now.toISOString()}
      timeZone={timezone}
    />
  );
}
