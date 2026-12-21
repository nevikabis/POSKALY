import { setRequestLocale } from "next-intl/server";
import { TransferForm } from "@/components/inventory/transfer-form";
import { requirePermission } from "@/lib/access/page-guard";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { transferFormPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Inventory → Transfers → Request stock: ask another branch for stock, to a
 * branch the person works at. The branch asked approves (then ships) or
 * declines it, as a request from the till does.
 */
export default async function RequestStockPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.transfer");
  const { sources: mine, destinations: everyBranch } = await transferFormPageData(inventoryViewerOf(session.user));

  return (
    <TransferForm
      mode="request"
      sources={mine.map((location) => ({ _id: location._id, name: location.name }))}
      destinations={everyBranch.map((location) => ({ _id: location._id, name: location.name }))}
      defaultFromId={(mine.find((location) => location.isDefault) ?? mine[0])?._id ?? ""}
    />
  );
}
