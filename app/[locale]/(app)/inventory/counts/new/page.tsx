import { setRequestLocale } from "next-intl/server";
import { CountStartForm } from "@/components/inventory/count-start-form";
import { requirePermission } from "@/lib/access/page-guard";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { newCountPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Inventory → Stock counts → Start. */
export default async function NewCountPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.count");
  const locations = await newCountPageData(inventoryViewerOf(session.user));
  return (
    <CountStartForm
      locations={locations.map((location) => ({ _id: location._id, name: location.name }))}
      defaultLocationId={(locations.find((location) => location.isDefault) ?? locations[0])?._id ?? ""}
    />
  );
}
