import { setRequestLocale } from "next-intl/server";
import { NewPriceList } from "@/components/price-lists/new-price-list";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T12 (COM-PL2): a new price list. `price_lists.manage`; plan feature `price_lists` (page-guard, join). */
export default async function NewPriceListPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("pricelists");
  await requirePermission(locale, "price_lists.manage");
  return <NewPriceList />;
}
