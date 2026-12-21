import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { GenericsPage } from "@/components/pharmacy/generics-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T1 Pharmacy (D-757): Products → Generics, the generic index (a pharmacy's alone: PAGE_FEATURES). Reads with products.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("pharmacy.medicines");
  const session = await requirePermission(locale, "products.view");
  return <GenericsPage canEdit={hasPermission(session.user.permissions, "products.edit")} />;
}
