import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { DeliveryDetailView } from "@/components/sales-orders/delivery-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isRecordId } from "@/lib/catalog/page-reads";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** CG3 W3-T9 (COM-SO5): a delivery and its proof. */
export default async function DeliveryPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  const session = await requirePermission(locale, "sales_orders.view");
  if (!isRecordId(id)) notFound();
  return <DeliveryDetailView id={id} canDeliver={hasPermission(session.user.permissions, "sales_orders.deliver")} />;
}
