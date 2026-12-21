import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT L Laundry (D-780): Laundry opens on its garments. BT port wave 6: the laundry type's own (`laundry.garments`). */
export default async function LaundryIndex({ params }: PageProps) {
  const { locale } = await params;
  await requireFeaturePage("laundry.garments");
  await requirePermission(locale, "jobs.view");
  redirect(await localeHref(locale, "/laundry/garments"));
}
