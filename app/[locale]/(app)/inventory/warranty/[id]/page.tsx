import { requireFeature } from "@/lib/port-shims/page-feature";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { WarrantyDetail } from "@/components/inventory/warranty/warranty-detail";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";
import { warrantyClaimPageData } from "@/lib/warranty/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One warranty claim (CG-44, D-497). One at a branch outside the viewer's, or another business's, is a 404. */
export default async function WarrantyClaimPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("warranty");
  await requirePermission(locale, ["inventory.view", "inventory.warranty"]);
  await requireInventorySwitch(locale, "warrantyClaims");
  const claim = await warrantyClaimPageData(id);
  if (!claim) notFound();
  return <WarrantyDetail claim={claim} />;
}
