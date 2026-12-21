import { setRequestLocale } from "next-intl/server";
import { BulkPricePage } from "@/components/products/bulk-price/bulk-price-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/**
 * BT A shared (D-774): Products → Bulk price change, a category's, a brand's or a supplier's prices moved by a percent or an
 * amount, or set, rounded, previewed before they are written (products.edit).
 */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("prices");
  await requirePermission(locale, "products.edit");
  return <BulkPricePage />;
}
