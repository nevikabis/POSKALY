import { setRequestLocale } from "next-intl/server";
import { OrderForm } from "@/components/sales-orders/order-form";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T9 (COM-SO2): a new sales order. */
export default async function NewSalesOrderPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  await requirePermission(locale, "sales_orders.manage");
  return <OrderForm canConfirm />;
}
