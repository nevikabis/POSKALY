import { setRequestLocale } from "next-intl/server";
import { ReceiptsDataTable } from "@/components/receivables/receipts-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { CustomerReceiptListQuerySchema } from "@/lib/accounting/money-schemas";
import { listCustomerReceipts } from "@/lib/receivables/customer-receipts";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Accounting → Customer receipts: what customers paid toward their dues, at the viewer's branches, newest first; a period and an export (C2 item 5). */
export default async function CustomerReceiptsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["sales.receipt", "accounting.view"]);
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = accountingViewerOf(session.user);
  const query = parsePageQuery(await searchParams, CustomerReceiptListQuerySchema);
  // C2 item 5: one clock for the date filter's named periods and the picker's presets.
  const now = new Date();
  const [list, locations] = await Promise.all([listCustomerReceipts({ ...query, now }, viewer), visibleBranches(viewer.scope)]);
  return (
    <ReceiptsDataTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      now={now.toISOString()}
      locations={locations}
      canReceive={hasPermission(viewer.permissions, "sales.receipt")}
      canSeeAging={hasPermission(viewer.permissions, STATEMENT_PERMISSIONS.receivablesAging)}
      customerFilter={query.customerId ? { id: query.customerId, name: list.items[0]?.customer.name ?? null } : null}
    />
  );
}
