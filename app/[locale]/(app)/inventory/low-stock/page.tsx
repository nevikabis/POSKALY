import { setRequestLocale } from "next-intl/server";
import { LowStockTable } from "@/components/inventory/low-stock-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { LowStockQuerySchema } from "@/lib/inventory/inventory-schemas";
import { lowStockPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Inventory → Low stock: the levels at or below their reorder point. */
export default async function LowStockPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const { list, locations } = await lowStockPageData(parsePageQuery(await searchParams, LowStockQuerySchema), viewer);

  return (
    <LowStockTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
      can={{
        adjust: hasPermission(session.user.permissions, "inventory.adjust"),
        order: hasPermission(session.user.permissions, "purchasing.create"),
      }}
    />
  );
}
