import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * BT Wave 1 merge (D-777): the bare /auto-parts (the old menu entry and old links) opens Find a part (part numbers), the first page. The
 * sections live at `/auto-parts/<section>`; the type-only feature gates this address as it does them (PAGE_FEATURES).
 */
export default async function AutoPartsIndex({ params }: PageProps) {
  const { locale } = await params;
  await requireFeaturePage("autoparts.vehicles");
  await requirePermission(locale, ["products.view", "customers.view", "sales.view"]);
  redirect(await localeHref(locale, "/auto-parts/numbers"));
}
