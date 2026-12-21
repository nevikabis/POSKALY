import { setRequestLocale } from "next-intl/server";
import { CountsDataTable } from "@/components/inventory/counts-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { CountListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { countsPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Inventory → Stock counts: the count sheets at the viewer's branches. */
export default async function CountsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const { list, locations } = await countsPageData(parsePageQuery(await searchParams, CountListQuerySchema), viewer);
  return (
    <CountsDataTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
      can={{ count: hasPermission(session.user.permissions, "inventory.count") }}
      now={new Date().toISOString()}
    />
  );
}
