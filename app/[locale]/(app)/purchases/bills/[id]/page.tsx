import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { SupplierBillDetail } from "@/components/purchasing/supplier-bill-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { getSupplierBill } from "@/lib/purchasing/supplier-bills";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One supplier bill. A bill at a branch outside the viewer's is a 404. */
export default async function SupplierBillPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  const bill = await getSupplierBill(id, purchasingViewerOf(session.user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <SupplierBillDetail bill={bill} />;
}
