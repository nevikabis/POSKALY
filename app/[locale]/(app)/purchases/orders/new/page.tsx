import { hasFeature } from "@/lib/business-type";
import { setRequestLocale } from "next-intl/server";
import { PurchaseOrderForm } from "@/components/purchasing/purchase-order-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Orders → New; `?supplierId=` starts it for that supplier (the supplier page's button). */
export default async function NewPurchaseOrderPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.create");
  const query = await searchParams;
  const supplierId = typeof query.supplierId === "string" ? query.supplierId : undefined;
  const [options, supplier] = await Promise.all([
    purchasingFormOptions(purchasingViewerOf(session.user)),
    supplierId ? findSupplierForPurchase(supplierId) : Promise.resolve(null),
  ]);
  return (
    <PurchaseOrderForm
      fashionSizing={await hasFeature("fashion.sizing")}
      options={options}
      canSend={hasPermission(session.user.permissions, "purchasing.approve")}
      defaultSupplier={
        supplier && supplier.isActive
          ? { id: supplier.id, name: supplier.name, code: supplier.code, phone: supplier.phone, paymentTermsDays: supplier.paymentTermsDays }
          : null
      }
    />
  );
}
