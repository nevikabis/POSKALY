import { setRequestLocale } from "next-intl/server";
import { InventoryDataTable } from "@/components/inventory/inventory-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { InventoryListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { stockPageData } from "@/lib/inventory/page-data";
import { serialOverview } from "@/lib/inventory/serial-lists";
import { SerialsLink } from "@/components/inventory/serials/serials-link";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Inventory → Stock: the units on hand per item, at one branch or across the
 * ones the viewer may see. The query string is parsed exactly as
 * `GET /api/inventory` parses it, so a pasted URL shows what was on screen.
 */
export default async function InventoryPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const permissions = session.user.permissions;
  const list = await stockPageData(parsePageQuery(await searchParams, InventoryListQuerySchema), viewer);
  // CRM 2 P36–P37: a business that keeps serials gets the way to them; one that does not sees the page as before.
  const serials = await serialOverview(viewer);

  return (
    <>
      {serials.tracked ? <SerialsLink flagged={hasPermission(permissions, "inventory.adjust") ? serials.flagged : 0} /> : null}
      <InventoryDataTable
        data={list.items}
        pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
        locations={list.locations}
        can={{
          adjust: hasPermission(permissions, "inventory.adjust"),
          viewCost: viewer.canViewCost,
          openProduct: hasPermission(permissions, "products.edit"),
        }}
      />
    </>
  );
}
