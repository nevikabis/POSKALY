import { setRequestLocale } from "next-intl/server";
import { DigitalProductsPage } from "@/components/digital/digital-products-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Products -> Digital goods (CG3 W3-T7, DG1): the products delivered as a code, a file, a provider call or a credit. Needs digital.manage. */
export default async function DigitalProductsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  await requirePermission(locale, "digital.manage");
  return <DigitalProductsPage />;
}
