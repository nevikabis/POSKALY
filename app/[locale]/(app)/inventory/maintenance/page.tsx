import { requireFeaturePage } from "@/lib/business-type/page";
import { setRequestLocale } from "next-intl/server";
import { MaintenancePage } from "@/components/asset-maintenance/maintenance-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 1 Lane S (D-778): Inventory → Maintenance (Settings → Inventory "Asset maintenance"; the plan feature `assets.maintenance`: PAGE_FEATURES). Reads with See stock or `inventory.maintenance`. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("maintenance");
  const session = await requirePermission(locale, ["inventory.view", "inventory.maintenance"]);
  return <MaintenancePage canEdit={hasPermission(session.user.permissions, "inventory.maintenance")} />;
}
