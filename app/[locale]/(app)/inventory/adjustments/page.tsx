import { setRequestLocale } from "next-intl/server";
import { AdjustmentsDataTable } from "@/components/inventory/adjustments-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { AdjustmentListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { adjustmentsPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Inventory → Adjustments: every manual and system correction, with what waits for approval. */
export default async function AdjustmentsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const query = parsePageQuery(await searchParams, AdjustmentListQuerySchema);
  const { list, locations, pendingCount } = await adjustmentsPageData(query, viewer);

  return (
    <AdjustmentsDataTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      locations={locations}
      can={{ adjust: hasPermission(session.user.permissions, "inventory.adjust"), viewCost: viewer.canViewCost }}
      pendingCount={pendingCount}
      now={new Date().toISOString()}
    />
  );
}
