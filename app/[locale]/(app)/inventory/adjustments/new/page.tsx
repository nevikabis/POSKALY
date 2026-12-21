import { setRequestLocale } from "next-intl/server";
import { AdjustmentForm } from "@/components/inventory/adjustment-form";
import { requirePermission } from "@/lib/access/page-guard";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { newAdjustmentPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Inventory → Adjustments → New. */
export default async function NewAdjustmentPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.adjust");
  const { locations, approvalRequired } = await newAdjustmentPageData(inventoryViewerOf(session.user));

  return (
    <AdjustmentForm
      locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
      defaultLocationId={(locations.find((location) => location.isDefault) ?? locations[0])?._id ?? ""}
      approvalRequired={approvalRequired}
    />
  );
}
