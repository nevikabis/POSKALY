import { setRequestLocale } from "next-intl/server";
import { requireFeaturePage } from "@/lib/business-type/page";
import { SizeChartsPage } from "@/components/fashion/size-charts-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T2 Fashion (D-766): Products → Size charts, the customer's size charts (a fashion shop's alone: PAGE_FEATURES). Reads with products.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("fashion.sizing");
  const session = await requirePermission(locale, "products.view");
  return <SizeChartsPage canEdit={hasPermission(session.user.permissions, "products.edit")} />;
}
