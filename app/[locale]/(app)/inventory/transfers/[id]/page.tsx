import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { TransferDetails } from "@/components/inventory/transfer-details";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { NotFoundError } from "@/lib/api/errors";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { transferPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One transfer. A transfer neither end of which is in the viewer's branches is a 404. */
export default async function TransferPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  const transfer = await transferPageData(id, inventoryViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <TransferDetails transfer={transfer} canTransfer={hasPermission(session.user.permissions, "inventory.transfer")} />;
}
