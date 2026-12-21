import { setRequestLocale } from "next-intl/server";
import { TransferForm } from "@/components/inventory/transfer-form";
import { requirePermission } from "@/lib/access/page-guard";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { transferFormPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Inventory → Transfers → Create. Only a branch the person works at can be the source. */
export default async function NewTransferPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.transfer");
  const { sources, destinations } = await transferFormPageData(inventoryViewerOf(session.user));

  return (
    <TransferForm
      sources={sources.map((location) => ({ _id: location._id, name: location.name }))}
      destinations={destinations.map((location) => ({ _id: location._id, name: location.name }))}
      defaultFromId={(sources.find((location) => location.isDefault) ?? sources[0])?._id ?? ""}
    />
  );
}
