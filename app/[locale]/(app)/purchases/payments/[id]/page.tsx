import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { SupplierPaymentDetail } from "@/components/purchasing/supplier-payment-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { getSupplierPayment } from "@/lib/purchasing/supplier-payments";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One supplier payment. A payment from a branch outside the viewer's is a 404. */
export default async function SupplierPaymentPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  const payment = await getSupplierPayment(id, purchasingViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <SupplierPaymentDetail payment={payment} />;
}
