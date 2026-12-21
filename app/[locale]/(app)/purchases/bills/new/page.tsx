import { setRequestLocale } from "next-intl/server";
import { SupplierBillForm } from "@/components/purchasing/supplier-bill-form";
import { requirePermission } from "@/lib/access/page-guard";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Purchasing → Bills → New. From a receipt (`?supplierId=&locationId=&receipt=`)
 * it starts with that receipt's goods; an archived supplier can still be billed.
 */
export default async function NewSupplierBillPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.bill");
  const query = await searchParams;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const supplierId = text(query.supplierId);
  const [options, supplier] = await Promise.all([
    purchasingFormOptions(purchasingViewerOf(session.user)),
    supplierId ? findSupplierForPurchase(supplierId) : Promise.resolve(null),
  ]);
  return (
    <SupplierBillForm
      options={options}
      defaultSupplier={
        supplier
          ? { id: supplier.id, name: supplier.name, code: supplier.code, phone: supplier.phone, paymentTermsDays: supplier.paymentTermsDays }
          : null
      }
      defaultLocationId={text(query.locationId)}
      preselectReceiptId={text(query.receipt)}
    />
  );
}
