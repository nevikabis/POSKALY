import { setRequestLocale } from "next-intl/server";
import { OrderDetailView } from "@/components/sales-orders/order-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { isRecordId } from "@/lib/catalog/page-reads";
import { notFound } from "next/navigation";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** CG3 W3-T9 (COM-SO3): one sales order. `?deliver=1` opens the delivery sheet. */
export default async function SalesOrderPage({ params, searchParams }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  const session = await requirePermission(locale, "sales_orders.view");
  if (!isRecordId(id)) notFound();
  const query = await searchParams;
  return <OrderDetailView id={id} permissions={session.user.permissions} autoDeliver={query.deliver === "1"} />;
}
