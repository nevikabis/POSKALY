import { requireFeaturePage } from "@/lib/business-type/page";
import { setRequestLocale } from "next-intl/server";
import { AssetMaintenancePage } from "@/components/asset-maintenance/asset-maintenance-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; assetId: string }>;
}

/** BT Wave 1 Lane S (D-778): one asset's maintenance (tickets, planned service, downtime, its booking resource). Reads with See stock or `inventory.maintenance`. */
export default async function Route({ params }: PageProps) {
  const { locale, assetId } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("maintenance");
  const session = await requirePermission(locale, ["inventory.view", "inventory.maintenance"]);
  return <AssetMaintenancePage assetId={assetId} canEdit={hasPermission(session.user.permissions, "inventory.maintenance")} />;
}
