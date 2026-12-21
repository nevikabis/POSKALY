import { setRequestLocale } from "next-intl/server";
import { MarginPage } from "@/components/digital/margin-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Products -> Digital goods -> Margin (BT T4 Digital Goods, D-762): revenue, known cost and margin of the codes sold (digital.manage). */
export default async function DigitalMarginRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  await requirePermission(locale, ["digital.manage"]);
  return <MarginPage />;
}
