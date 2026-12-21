import { getBusinessType, hasFeature } from "@/lib/business-type";
import { setRequestLocale } from "next-intl/server";
import { ProductForm } from "@/components/products/product-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { newProductPageData } from "@/lib/products/page-data";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** A new product. The editor's reference data is read here so the form is right on its first paint. */
export default async function NewProductPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.create");
  const { options, opening } = await newProductPageData(inventoryViewerOf(session.user));
  return (
    <ProductForm
      continueSetup={["electronics", "electronics_installments"].includes(await getBusinessType()) && hasPermission(session.user.permissions, "products.edit")}
      options={options}
      canViewCost={hasPermission(session.user.permissions, "products.view_cost")}
      canDelete={false}
      canSetLoyalty={hasPermission(session.user.permissions, "settings.loyalty")}
      opening={opening}
      newMedicine={hasPermission(session.user.permissions, "products.edit") && (await hasFeature("pharmacy.medicines"))}
    />
  );
}
