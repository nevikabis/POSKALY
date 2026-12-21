import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { OrderEdit } from "@/components/sales-orders/order-edit";
import { requirePermission } from "@/lib/access/page-guard";
import { isRecordId } from "@/lib/catalog/page-reads";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** CG3 W3-T9 (COM-SO2): edit a draft, or a confirmed order nothing has been delivered on. */
export default async function EditSalesOrderPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  await requirePermission(locale, "sales_orders.manage");
  if (!isRecordId(id)) notFound();
  return <OrderEdit id={id} canConfirm />;
}
