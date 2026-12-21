import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { GoodsReceiptDetail } from "@/components/purchasing/goods-receipt-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { getGoodsReceipt } from "@/lib/purchasing/goods-receipts";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One goods receipt. A receipt at a branch outside the viewer's is a 404. */
export default async function GoodsReceiptPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  const receipt = await getGoodsReceipt(id, purchasingViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <GoodsReceiptDetail receipt={receipt} />;
}
