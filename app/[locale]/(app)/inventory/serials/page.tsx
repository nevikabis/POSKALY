import { setRequestLocale } from "next-intl/server";
import { SerialsWorkspace } from "@/components/inventory/serials/serials-workspace";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { activeStockLocations } from "@/lib/inventory/inventory-list";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Inventory → Serial numbers (CRM 2 P36–P37, X2-B): find a unit by its
 * serial (IMEI) with its whole history; for the people who adjust stock, the
 * flagged units to check and the serials of units on hand to register.
 */
export default async function SerialsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  await requireInventorySwitch(locale, "serial");
  const canAdjust = hasPermission(session.user.permissions, "inventory.adjust");
  const locations = canAdjust ? await activeStockLocations(inventoryViewerOf(session.user)) : [];
  const q = (await searchParams).q;

  return (
    <SerialsWorkspace
      initialQuery={typeof q === "string" ? q : ""}
      canAdjust={canAdjust}
      locations={locations.map((location) => ({ _id: location._id, name: location.name, isDefault: location.isDefault === true }))}
    />
  );
}
