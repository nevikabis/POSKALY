import { setRequestLocale } from "next-intl/server";
import { SupplierPaymentForm } from "@/components/purchasing/supplier-payment-form";
import { requirePermission } from "@/lib/access/page-guard";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Payments → New; from a bill (`?supplierId=&billId=`) it starts paying that bill. */
export default async function NewSupplierPaymentPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.pay");
  const query = await searchParams;
  const supplierId = typeof query.supplierId === "string" ? query.supplierId : undefined;
  const [options, supplier] = await Promise.all([
    purchasingFormOptions(purchasingViewerOf(session.user)),
    supplierId ? findSupplierForPurchase(supplierId) : Promise.resolve(null),
  ]);
  return (
    <SupplierPaymentForm
      options={options}
      defaultSupplier={
        supplier
          ? { id: supplier.id, name: supplier.name, code: supplier.code, phone: supplier.phone, paymentTermsDays: supplier.paymentTermsDays }
          : null
      }
      preselectBillId={typeof query.billId === "string" ? query.billId : undefined}
    />
  );
}
