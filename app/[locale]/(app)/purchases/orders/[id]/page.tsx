import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PurchaseOrderDetail } from "@/components/purchasing/purchase-order-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { inventoryToday } from "@/lib/inventory/inventory-period";
import { getPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One purchase order. An order at a branch outside the viewer's is a 404. */
export default async function PurchaseOrderPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  const order = await getPurchaseOrder(id, purchasingViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <PurchaseOrderDetail order={order} today={await inventoryToday()} />;
}
