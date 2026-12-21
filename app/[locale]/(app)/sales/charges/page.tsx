import { setRequestLocale } from "next-intl/server";
import { ChargesPage } from "@/components/hardware/charges-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string }>;
}

/** BT Lane H Hardware (D-776): Sales → Charges, the sales' typed charges by code (Settings → Inventory "Invoice charges"). Reads with sales.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("charges");
  await requirePermission(locale, "sales.view");
  return <ChargesPage />;
}
