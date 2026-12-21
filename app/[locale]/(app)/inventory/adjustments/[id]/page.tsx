import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { AdjustmentDetail } from "@/components/inventory/adjustment-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { adjustmentPageData } from "@/lib/inventory/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One adjustment. A document in a branch the viewer is not scoped to is a 404. */
export default async function AdjustmentPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "inventory.view");
  const adjustment = await adjustmentPageData(id, inventoryViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <AdjustmentDetail adjustment={adjustment} />;
}
