import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ProductForm } from "@/components/products/product-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { productEditPageData } from "@/lib/products/page-data";
import { scopeOf } from "@/lib/access/scope";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { hasFeature } from "@/lib/business-type";
import { readMedicineProfile } from "@/lib/pharmacy/medicine-profiles";
import { readStyleAttributes } from "@/lib/fashion/style-attributes";
import { readRelations } from "@/lib/product-relations/product-relations";
import { readProductSpec } from "@/lib/specifications/product-specs";
import { MedicineCard } from "@/components/pharmacy/medicine-card";
import { StyleAttributesCard } from "@/components/fashion/style-attributes-card";
import { RelationsCard } from "@/components/products/relations-card/relations-card";
import { ModelSpecCard } from "@/components/electronics/model-spec-card";
import { readDeviceProfile } from "@/lib/electronics/device-profiles";
import { readGradePrices } from "@/lib/electronics/device-units";
import { readCrossSell } from "@/lib/cross-sell/cross-sell";
import { DeviceProfileCard } from "@/components/electronics/device-profile-card";
import { GradePricesCard } from "@/components/electronics/grade-prices-card";
import { CrossSellCard } from "@/components/electronics/cross-sell-card";
// Posmic CG-37 (D-490): the packs a stock item is bought and sold in.
import { UnitsCard } from "@/components/products/product-form/units-card";
import { readProductPackUnits } from "@/lib/pack-units/pack-unit-store";
import { packUnitOptionsOf } from "@/lib/pack-units/pack-unit-view";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** The product editor. Cost is read only for a seat that may see it. */
export default async function EditProductPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.edit");
  const canViewCost = hasPermission(session.user.permissions, "products.view_cost");
  // G4: stock and opening stock at the branches this viewer works at.
  const scope = scopeOf({
    isOwner: session.user.isOwner === true,
    locationIds: session.user.locationIds ?? [],
    registerIds: session.user.registerIds ?? [],
  });
  const data = await productEditPageData(id, { canViewCost, scope, viewer: inventoryViewerOf(session.user) });
  if (!data) notFound();
  const { product, options, branches, opening, openingSlots } = data;
  // BT port wave 1: the product's business-type cards under the form (posmic's product edit page).
  const canEditProduct = hasPermission(session.user.permissions, "products.edit");
  const isStock = product.kind === "stock";
  const medicineShop = await hasFeature("pharmacy.medicines");
  const partsAllowed = await hasFeature("autoparts.vehicles");
  const [medicine, style, relations, spec, device, crossSell] = await Promise.all([
    isStock && medicineShop ? readMedicineProfile(product._id).catch(() => null) : null,
    isStock && (await hasFeature("fashion.sizing")) ? readStyleAttributes(product._id).catch(() => null) : null,
    medicineShop || !partsAllowed ? null : readRelations(product._id).catch(() => null),
    (await hasFeature("spec")) ? readProductSpec(product._id).catch(() => null) : null,
    // BT port wave 4: an electronics shop's device profile (and its grade prices), and the cross-sell suggestions.
    isStock && (await hasFeature("electronics.devices")) ? readDeviceProfile(product._id).catch(() => null) : null,
    (await hasFeature("crosssell")) ? readCrossSell(product._id).catch(() => null) : null,
  ]);
  const grades = device && (device as { trackSerials?: boolean }).trackSerials ? await readGradePrices(product._id).catch(() => null) : null;
  const packUnits = isStock ? await readProductPackUnits(product._id).catch(() => null) : null;
  return (
    <>
    <ProductForm
      key={`${product._id}:${product.updatedAt}`}
      product={product}
      options={options}
      canViewCost={canViewCost}
      canDelete={hasPermission(session.user.permissions, "products.delete")}
      canSetLoyalty={hasPermission(session.user.permissions, "settings.loyalty")}
      branchStock={{ branches, scoped: scope.locationIds !== null }}
      opening={opening}
      openingSlots={openingSlots}
    />
    <div className="mt-6 space-y-6" data-bt-cards="">
      {packUnits ? <UnitsCard productId={product._id} initial={packUnits} units={packUnitOptionsOf(options.units)} canEdit={canEditProduct} /> : null}
      {medicine ? <MedicineCard productId={product._id} initial={medicine as never} canEdit={canEditProduct} /> : null}
      {style ? <StyleAttributesCard productId={product._id} initial={style as never} canEdit={canEditProduct} /> : null}
      {spec ? <ModelSpecCard productId={product._id} model={null} spec={spec as never} canEdit={canEditProduct} /> : null}
      {device ? <DeviceProfileCard productId={product._id} initial={device as never} canEdit={canEditProduct} /> : null}
      {grades ? <GradePricesCard initial={grades as never} canEdit={canEditProduct} /> : null}
      {crossSell ? <CrossSellCard initial={crossSell as never} canEdit={canEditProduct} /> : null}
      {relations ? <RelationsCard initial={relations as never} canEdit={canEditProduct} /> : null}
    </div>
    </>
  );
}
