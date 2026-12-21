import { setRequestLocale } from "next-intl/server";
import { VehiclesPage } from "@/components/hardware/vehicles-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT Lane H Hardware (D-776): Sales → Vehicles (Settings → Inventory "Delivery vehicles"; the sales orders' feature: PAGE_FEATURES). Reads with sales_orders.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("vehicle");
  const session = await requirePermission(locale, "sales_orders.view");
  return <VehiclesPage canEdit={hasPermission(session.user.permissions, "sales_orders.manage")} />;
}
