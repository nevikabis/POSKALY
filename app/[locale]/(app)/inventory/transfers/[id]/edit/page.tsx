import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { TransferForm } from "@/components/inventory/transfer-form";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { transferFormPageData, transferPageData } from "@/lib/inventory/page-data";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Inventory → Transfers → Edit: a draft only, by the branch that sends it. */
export default async function EditTransferPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.transfer");
  const viewer = inventoryViewerOf(session.user);
  const transfer = await transferPageData(id, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  if (transfer.status !== "draft" || !transfer.access.canEdit) redirect(await localeHref(locale, `/inventory/transfers/${id}`));

  const { sources, destinations } = await transferFormPageData(viewer);
  return (
    <TransferForm
      sources={sources.map((location) => ({ _id: location._id, name: location.name }))}
      destinations={destinations.map((location) => ({ _id: location._id, name: location.name }))}
      defaultFromId={transfer.from.id}
      initial={{
        id: transfer.id,
        fromLocationId: transfer.from.id,
        toLocationId: transfer.to.id,
        reference: transfer.reference ?? "",
        note: transfer.note ?? "",
        lines: transfer.items.map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          name: item.name,
          variantName: item.variantName,
          sku: item.sku,
          quantity: item.quantity,
          unit: item.unit,
          availableAtSource: item.availableAtSource ?? 0,
        })),
      }}
    />
  );
}
