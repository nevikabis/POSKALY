import { setRequestLocale } from "next-intl/server";
import { PriceListRecord } from "@/components/price-lists/price-list-record";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** CG3 W3-T12 (COM-PL3, COM-PL4): one price list. `price_lists.view` reads (values as text without `price_lists.manage`). */
export default async function PriceListPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("pricelists");
  const session = await requirePermission(locale, "price_lists.view");
  return <PriceListRecord id={id} canManage={hasPermission(session.user.permissions, "price_lists.manage")} />;
}
