import { setRequestLocale } from "next-intl/server";
import { RegisterSessionsDataTable } from "@/components/sales/register-sessions-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { registerSessionsPageData } from "@/lib/sales/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Sales → Register sessions: the drawers opened at the viewer's branches (a cashier's own, `drawerReaderOf`), open ones with live totals unless counted blind (`sales.view`). */
export default async function RegisterSessionsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const { list, branches, registers, people, now, timezone } = await registerSessionsPageData(session.user, await searchParams);
  return (
    <RegisterSessionsDataTable
      data={list.rows}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: Math.max(1, Math.ceil(list.total / list.limit)) }}
      branches={branches}
      registers={registers}
      people={people}
      now={now.toISOString()}
      timeZone={timezone}
    />
  );
}
