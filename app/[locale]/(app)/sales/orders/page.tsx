import { setRequestLocale } from "next-intl/server";
import { OrdersList } from "@/components/sales-orders/orders-list";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T9 (COM-SO1): Sales → Sales orders. Plan feature `sales_orders` (page-guard PAGE_FEATURES, join); `sales_orders.view`. */
export default async function SalesOrdersPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  const session = await requirePermission(locale, "sales_orders.view");
  return <OrdersList canManage={hasPermission(session.user.permissions, "sales_orders.manage")} canDeliver={hasPermission(session.user.permissions, "sales_orders.deliver")} />;
}
