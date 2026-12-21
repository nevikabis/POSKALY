import { setRequestLocale } from "next-intl/server";
import { PurchaseOrdersTable } from "@/components/purchasing/purchase-orders-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { listPurchaseOrders } from "@/lib/purchasing/purchase-orders";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { PurchaseOrderListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Orders, at the viewer's branches. */
export default async function PurchaseOrdersPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = purchasingViewerOf(session.user);
  const [list, options] = await Promise.all([
    listPurchaseOrders(parsePageQuery(await searchParams, PurchaseOrderListQuerySchema), viewer),
    purchasingFormOptions(viewer),
  ]);
  return (
    <PurchaseOrdersTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      branches={options.branches}
      now={new Date().toISOString()}
      canCreate={hasPermission(session.user.permissions, "purchasing.create")}
    />
  );
}
