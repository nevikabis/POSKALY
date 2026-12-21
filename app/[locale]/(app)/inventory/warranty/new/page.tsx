import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { WarrantyNew } from "@/components/inventory/warranty/warranty-new";
import { requireInventorySwitch, requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** A new warranty claim (CG-44, D-497): find the unit, say what is wrong with it. */
export default async function NewWarrantyClaimPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("warranty");
  await requirePermission(locale, "inventory.warranty");
  await requireInventorySwitch(locale, "warrantyClaims");
  return <WarrantyNew />;
}
