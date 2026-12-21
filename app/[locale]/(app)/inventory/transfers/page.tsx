import { setRequestLocale } from "next-intl/server";
import { TransferRequestsBanner } from "@/components/inventory/transfer-requests-banner";
import { TransfersDataTable } from "@/components/inventory/transfers-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { TransferListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { transfersPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Inventory → Transfers: stock moving between branches. Either end sees a transfer. */
export default async function TransfersPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const { list, locations, waiting } = await transfersPageData(parsePageQuery(await searchParams, TransferListQuerySchema), viewer);

  return (
    <div className="space-y-4">
      {/* G3: requests from other branches waiting on this viewer's branches. */}
      <TransferRequestsBanner count={waiting} />
      <TransfersDataTable
        data={list.items}
        pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
        locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
        can={{ transfer: hasPermission(session.user.permissions, "inventory.transfer") }}
        now={new Date().toISOString()}
      />
    </div>
  );
}
