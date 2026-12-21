import { setRequestLocale } from "next-intl/server";
import { RequisitionsPage } from "@/components/purchasing/requisitions/requisitions-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W3 Wholesale (D-765): Inventory → Requisitions (Settings → Inventory "Purchase requisitions"): a branch asks for goods,
 * someone else approves, purchasing orders them. Reads and raises with inventory.view.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("requisition");
  const session = await requirePermission(locale, "inventory.view");
  const permissions = session.user.permissions;
  return <RequisitionsPage canOrder={hasPermission(permissions, "purchasing.create")} />;
}
