import { setRequestLocale } from "next-intl/server";
import { ClaimsPage } from "@/components/digital/claims-page";
import { NoAccess } from "@/components/digital/parts";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasFeature } from "@/lib/business-type";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Products -> Digital goods -> Claims (BT T5 Digital Goods, D-762): replace a defective code and the supplier claims
 * (digital.claims; a digital goods shop's alone, the type-only feature digital.review).
 */
export default async function DigitalClaimsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, ["digital.claims"]);
  if (!(await hasFeature("digital.review"))) return <NoAccess page="Claims" permission="digital.claims" />;
  return <ClaimsPage />;
}
