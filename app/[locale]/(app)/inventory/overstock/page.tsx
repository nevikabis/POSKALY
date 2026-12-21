import { setRequestLocale } from "next-intl/server";
import { OverstockPage } from "@/components/hardware/overstock-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT Lane H Hardware (D-776): Inventory → Overstock (Settings → Inventory "Maximum stock"). Reads with inventory.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("max");
  await requirePermission(locale, "inventory.view");
  return <OverstockPage />;
}
