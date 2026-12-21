import { setRequestLocale } from "next-intl/server";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { unitsPageData } from "@/lib/catalog/page-data";
import { UnitsManager } from "@/components/catalog/units/units-manager";
import type { UnitItem } from "@/components/catalog/units/types";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Products → Units. Opens with `products.view`; adding, editing and deleting
 * follow `products.create` / `.edit` / `.delete`, which the API checks again.
 */
export default async function UnitsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.view");
  const permissions = session.user.permissions;

  // Read here so the list paints with the page; null on a failed read, and
  // the screen loads it itself.
  const initialUnits: UnitItem[] | null = await unitsPageData();

  return (
    <UnitsManager
      initialUnits={initialUnits}
      canCreate={hasPermission(permissions, "products.create")}
      canEdit={hasPermission(permissions, "products.edit")}
      canDelete={hasPermission(permissions, "products.delete")}
    />
  );
}
