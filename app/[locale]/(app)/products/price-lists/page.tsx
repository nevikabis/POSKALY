import { setRequestLocale } from "next-intl/server";
import { PriceListsList } from "@/components/price-lists/price-lists-list";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T12 (COM-PL1): Products → Price lists. Plan feature `price_lists` (page-guard, join); `price_lists.view` reads, `price_lists.manage` changes. */
export default async function PriceListsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("pricelists");
  const session = await requirePermission(locale, "price_lists.view");
  return <PriceListsList canManage={hasPermission(session.user.permissions, "price_lists.manage")} />;
}
