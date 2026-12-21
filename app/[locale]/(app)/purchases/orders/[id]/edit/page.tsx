import { hasFeature } from "@/lib/business-type";
import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PurchaseOrderForm } from "@/components/purchasing/purchase-order-form";
import { requirePermission } from "@/lib/access/page-guard";
import { localeHref } from "@/lib/i18n/locale-routing";
import { NotFoundError } from "@/lib/api/errors";
import { getPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Editing a draft order; anything else goes back to the order. */
export default async function EditPurchaseOrderPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.create");
  const viewer = purchasingViewerOf(session.user);
  const order = await getPurchaseOrder(id, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  if (!order.can.edit) redirect(await localeHref(locale, `/purchases/orders/${id}`));
  return <PurchaseOrderForm fashionSizing={await hasFeature("fashion.sizing")} options={await purchasingFormOptions(viewer)} canSend={false} initial={order} />;
}
