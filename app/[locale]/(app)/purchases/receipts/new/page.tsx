import { setRequestLocale } from "next-intl/server";
import { GoodsReceiptForm } from "@/components/purchasing/goods-receipt-form";
import { requirePermission } from "@/lib/access/page-guard";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Goods received → without an order; `?supplierId=` starts it for that supplier. */
export default async function NewGoodsReceiptPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.receive");
  const query = await searchParams;
  const supplierId = typeof query.supplierId === "string" ? query.supplierId : undefined;
  const [options, supplier] = await Promise.all([
    purchasingFormOptions(purchasingViewerOf(session.user)),
    supplierId ? findSupplierForPurchase(supplierId) : Promise.resolve(null),
  ]);
  return (
    <GoodsReceiptForm
      options={options}
      defaultSupplier={
        supplier && supplier.isActive
          ? { id: supplier.id, name: supplier.name, code: supplier.code, phone: supplier.phone, paymentTermsDays: supplier.paymentTermsDays }
          : null
      }
    />
  );
}
