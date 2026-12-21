import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { DeliveryNote } from "@/components/sales-orders/delivery-note";
import { requirePermission } from "@/lib/access/page-guard";
import { isRecordId } from "@/lib/catalog/page-reads";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** CG3 W3-T9 (COM-SO6): the delivery note, printed by anyone who can see the delivery. */
export default async function DeliveryNotePage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("orders");
  await requirePermission(locale, "sales_orders.view");
  if (!isRecordId(id)) notFound();
  return <DeliveryNote id={id} />;
}
