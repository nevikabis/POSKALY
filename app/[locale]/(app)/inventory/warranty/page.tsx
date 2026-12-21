import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { WarrantyList } from "@/components/inventory/warranty/warranty-list";
import { hasPermission } from "@/lib/access/permissions";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { warrantyListPageData } from "@/lib/warranty/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Inventory → Warranty claims (CG-44, D-497), at the viewer's branches. */
export default async function WarrantyClaimsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("warranty");
  const session = await requirePermission(locale, ["inventory.view", "inventory.warranty"]);
  await requireInventorySwitch(locale, "warrantyClaims");
  const rows = await warrantyListPageData();
  return <WarrantyList rows={rows} canCreate={hasPermission(session.user.permissions, "inventory.warranty")} />;
}
