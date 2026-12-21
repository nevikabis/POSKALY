import { setRequestLocale } from "next-intl/server";
import { DealerNetworkPage } from "@/components/wholesale/network/dealer-network-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT W1 Wholesale (D-763): Customers → Dealer network (the type-only `wholesale.network`, PAGE_FEATURES): the customers by
 * trade, territory, area, rep and parent, the territories and areas, the network's offers, its orders and the report.
 * Reads with customers.view; each tab's writes and reads ask their own key on the server too.
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("wholesale.network");
  const session = await requirePermission(locale, "customers.view");
  const permissions = session.user.permissions;
  return (
    <DealerNetworkPage
      canEdit={hasPermission(permissions, "customers.edit")}
      canOffers={hasPermission(permissions, "marketing.promotions")}
      canOrders={hasPermission(permissions, "sales_orders.view")}
      canReport={hasPermission(permissions, "reports.sales") || hasPermission(permissions, "sales.view")}
    />
  );
}
