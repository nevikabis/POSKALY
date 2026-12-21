import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PurchaseReturnForm } from "@/components/purchasing/purchase-return-form";
import { ReturnReceiptChooser } from "@/components/purchasing/return-receipt-chooser";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { getGoodsReceipt, listGoodsReceipts } from "@/lib/purchasing/goods-receipts";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { PURCHASE_RETURN_REASONS, type PurchaseReturnReason } from "@/lib/purchasing/purchase-statuses";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Purchasing → Returns → New: against `?receipt=`, or first choose the receipt.
 * `&line=&qty=&reason=` fill one line in (the batch report's "Return to supplier").
 */
export default async function NewPurchaseReturnPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.return");
  const viewer = purchasingViewerOf(session.user);
  const search = await searchParams;
  const receiptId = search.receipt;
  if (typeof receiptId !== "string") {
    const recent = await listGoodsReceipts({ page: 1, limit: 20, billing: "all" }, viewer);
    return <ReturnReceiptChooser receipts={recent.items} />;
  }
  const receipt = await getGoodsReceipt(receiptId, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const lineId = typeof search.line === "string" ? search.line : undefined;
  const quantity = typeof search.qty === "string" ? Number(search.qty) : Number.NaN;
  const reason = typeof search.reason === "string" && (PURCHASE_RETURN_REASONS as readonly string[]).includes(search.reason) ? (search.reason as PurchaseReturnReason) : undefined;
  const initial = lineId && Number.isFinite(quantity) && quantity > 0 ? { lineId, quantity, ...(reason ? { reason } : {}) } : reason ? { reason } : undefined;
  return <PurchaseReturnForm receipt={receipt} initial={initial} />;
}
