import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the catalog domain's tables, read by `db.query`. See ./index.ts
 * for the rules every part follows.
 *
 * Two reach another domain: a product's default supplier and a group price's
 * customer group, each with its foreign key. Child rows come back in any
 * order: ask for `orderBy: { position: "asc" }`.
 */
export const catalogRelations = defineRelationsPart(schema, (r) => ({
  units: {
    products: r.many.products({ from: r.units._id, to: r.products.unitId }),
  },
  brands: {
    products: r.many.products({ from: r.brands._id, to: r.products.brandId }),
  },
  taxRates: {
    components: r.many.taxGroupComponents({ from: r.taxRates._id, to: r.taxGroupComponents.rateId }),
  },
  taxGroups: {
    components: r.many.taxGroupComponents({ from: r.taxGroups._id, to: r.taxGroupComponents.taxGroupId }),
    categories: r.many.categories({ from: r.taxGroups._id, to: r.categories.taxGroupId }),
    products: r.many.products({ from: r.taxGroups._id, to: r.products.taxGroupId }),
    locations: r.many.locations({ from: r.taxGroups._id, to: r.locations.defaultTaxGroupId }),
  },
  taxGroupComponents: {
    taxGroup: r.one.taxGroups({ from: r.taxGroupComponents.taxGroupId, to: r.taxGroups._id, optional: false }),
    rate: r.one.taxRates({ from: r.taxGroupComponents.rateId, to: r.taxRates._id, optional: false }),
  },
  categories: {
    parent: r.one.categories({ from: r.categories.parentId, to: r.categories._id, alias: "category_parent" }),
    children: r.many.categories({ from: r.categories._id, to: r.categories.parentId, alias: "category_parent" }),
    taxGroup: r.one.taxGroups({ from: r.categories.taxGroupId, to: r.taxGroups._id }),
    products: r.many.products({ from: r.categories._id, to: r.products.categoryId }),
  },
  locations: {
    stockFrom: r.one.locations({
      from: r.locations.stockFromLocationId,
      to: r.locations._id,
      alias: "location_stock_from",
    }),
    kiosks: r.many.locations({ from: r.locations._id, to: r.locations.stockFromLocationId, alias: "location_stock_from" }),
    defaultTaxGroup: r.one.taxGroups({ from: r.locations.defaultTaxGroupId, to: r.taxGroups._id }),
    registers: r.many.registers({ from: r.locations._id, to: r.registers.locationId }),
    kioskDevices: r.many.kiosks({ from: r.locations._id, to: r.kiosks.locationId }),
    kioskOrders: r.many.kioskOrders({ from: r.locations._id, to: r.kioskOrders.locationId }),
  },
  registers: {
    location: r.one.locations({ from: r.registers.locationId, to: r.locations._id, optional: false }),
    kioskOrderClaims: r.many.kioskOrders({ from: r.registers._id, to: r.kioskOrders.claimedRegisterId }),
  },
  products: {
    category: r.one.categories({ from: r.products.categoryId, to: r.categories._id }),
    brand: r.one.brands({ from: r.products.brandId, to: r.brands._id }),
    unit: r.one.units({ from: r.products.unitId, to: r.units._id }),
    taxGroup: r.one.taxGroups({ from: r.products.taxGroupId, to: r.taxGroups._id }),
    variants: r.many.productVariants({ from: r.products._id, to: r.productVariants.productId }),
    availableAt: r.many.productAvailableAt({ from: r.products._id, to: r.productAvailableAt.productId }),
    branchPrices: r.many.productBranchPrices({ from: r.products._id, to: r.productBranchPrices.productId }),
    groupPrices: r.many.productGroupPrices({ from: r.products._id, to: r.productGroupPrices.productId }),
    barcodes: r.many.barcodeRegistry({ from: r.products._id, to: r.barcodeRegistry.productId }),
    defaultSupplier: r.one.suppliers({ from: r.products.defaultSupplierId, to: r.suppliers._id }),
    combo: r.one.productCombos({ from: r.products._id, to: r.productCombos.productId }),
    inCombos: r.many.productComboItems({ from: r.products._id, to: r.productComboItems.productId }),
    kioskOrderLines: r.many.kioskOrderLines({ from: r.products._id, to: r.kioskOrderLines.productId }),
  },
  productCombos: {
    product: r.one.products({ from: r.productCombos.productId, to: r.products._id, optional: false }),
    items: r.many.productComboItems({ from: r.productCombos.productId, to: r.productComboItems.comboProductId }),
  },
  productComboItems: {
    combo: r.one.productCombos({ from: r.productComboItems.comboProductId, to: r.productCombos.productId, optional: false }),
    product: r.one.products({ from: r.productComboItems.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.productComboItems.variantId, to: r.productVariants._id }),
  },
  productVariants: {
    product: r.one.products({ from: r.productVariants.productId, to: r.products._id, optional: false }),
    kioskOrderLines: r.many.kioskOrderLines({ from: r.productVariants._id, to: r.kioskOrderLines.variantId }),
  },
  productAvailableAt: {
    product: r.one.products({ from: r.productAvailableAt.productId, to: r.products._id, optional: false }),
    location: r.one.locations({ from: r.productAvailableAt.locationId, to: r.locations._id, optional: false }),
  },
  productBranchPrices: {
    product: r.one.products({ from: r.productBranchPrices.productId, to: r.products._id, optional: false }),
    location: r.one.locations({ from: r.productBranchPrices.locationId, to: r.locations._id, optional: false }),
    variant: r.one.productVariants({ from: r.productBranchPrices.variantId, to: r.productVariants._id }),
  },
  productGroupPrices: {
    product: r.one.products({ from: r.productGroupPrices.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.productGroupPrices.variantId, to: r.productVariants._id }),
    group: r.one.customerGroups({ from: r.productGroupPrices.groupId, to: r.customerGroups._id, optional: false }),
  },
  barcodeRegistry: {
    product: r.one.products({ from: r.barcodeRegistry.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.barcodeRegistry.variantId, to: r.productVariants._id }),
  },
}));
