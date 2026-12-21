import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PurchaseReturnDetail } from "@/components/purchasing/purchase-return-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { getPurchaseReturn } from "@/lib/purchasing/purchase-returns";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One purchase return. A return at a branch outside the viewer's is a 404. */
export default async function PurchaseReturnPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  const purchaseReturn = await getPurchaseReturn(id, purchasingViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <PurchaseReturnDetail purchaseReturn={purchaseReturn} />;
}
