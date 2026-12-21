import { setRequestLocale } from "next-intl/server";
import { DeliverySetup } from "@/components/digital/delivery-setup";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasFeature } from "@/lib/business-type";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; productId: string }>;
}

/**
 * Products -> Digital goods -> one product (CG3 W3-T7, DG2): how it is delivered. Needs digital.manage to read and change. BT T3
 * Digital Goods (D-773): a digital goods shop (`digital.review`) also sets the daily limit per customer and the region.
 */
export default async function DeliverySetupRoute({ params }: PageProps) {
  const { locale, productId } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, "digital.manage");
  return <DeliverySetup productId={productId} canManage={hasPermission(session.user.permissions, "digital.manage")} limitsOn={(await hasFeature("digital.review"))} />;
}
