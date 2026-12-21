import { setRequestLocale } from "next-intl/server";
import { MovementsView } from "@/components/inventory/movements-view";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { parsePageQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { MovementListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { movementsPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Inventory → Movements: the ledger, newest first, for one item or for everything the viewer may see. */
export default async function MovementsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = inventoryViewerOf(session.user);
  const query = parsePageQuery(await searchParams, MovementListQuerySchema);
  const { initial, locations, itemLabel } = await movementsPageData(query, viewer);

  return (
    <MovementsView
      initial={initial}
      filters={{
        productId: query.productId,
        variantId: query.variantId,
        location: query.location,
        kind: query.kind,
        oversold: Boolean(query.oversold),
        date: query.date,
      }}
      now={new Date().toISOString()}
      itemLabel={itemLabel}
      locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
      canViewCost={viewer.canViewCost}
    />
  );
}
