/**
 * Shape of GET /api/products/form-options.
 *
 * Kept apart from `form-options.ts` so the client editor can import the types
 * without pulling the database code the builder needs.
 */

export type ProductFormCategory = {
  _id: string;
  name: string;
  slug: string;
  parentId: string | null;
  /** Ancestor names ending in this category's own name. */
  path: string[];
  isLeaf: boolean;
  /** The group this category taxes its products at, when it sets one. */
  taxGroupId: string | null;
  /** The loyalty % it gives its products, when it sets one (lib/loyalty/earn-rates.ts). */
  loyaltyEarnPercent?: number | null;
  options?: {
    name: string;
    position?: number;
    values: { value: string; colorCode?: string; position?: number }[];
  }[];
};

export type ProductFormBrand = { _id: string; name: string };

export type ProductFormUnit = { _id: string; name: string; symbol: string; decimals: number };

export type ProductFormTaxGroup = {
  _id: string;
  name: string;
  code?: string;
  /** Total rate in percent (compound rates included). */
  rate: number;
};

export type ProductFormSupplier = { _id: string; name: string };

/** An active branch, for "Sold at" and "Prices by branch". */
export type ProductFormBranch = { _id: string; name: string; isDefault: boolean };

/** A customer group, for "Customer group prices": its own discount is what it pays without a row. */
export type ProductFormCustomerGroup = { _id: string; name: string; discountPercent: number };

export type ProductFormOptions = {
  categories: ProductFormCategory[];
  brands: ProductFormBrand[];
  units: ProductFormUnit[];
  taxGroups: ProductFormTaxGroup[];
  /** M3's suppliers, once they exist; empty until then. */
  suppliers: ProductFormSupplier[];
  /** Settings → Tax default group: what a product with no class falls back to (below its category). */
  defaultTaxGroupId: string | null;
  /** `general.pricesIncludeTax`: how the price field is labelled. */
  pricesIncludeTax: boolean;
  /** Active branches, default first; the branch cards show with two or more. */
  branches?: ProductFormBranch[];
  /** Customer groups by name; the "Customer group prices" card shows when there is one. */
  customerGroups?: ProductFormCustomerGroup[];
  /** Settings → Loyalty, for what a product or category with no % of its own earns. */
  loyalty?: ProductFormLoyalty;
  /** Settings → Gift cards → Gift cards: a new product may be of kind "Gift card" only while it is on. */
  giftCards?: boolean;
  /** Whether kiosk ordering is enabled in Settings. */
  appointmentsOn?: boolean;
  /** rst-t2: the shop's type is a restaurant one: the product form shows the restaurant card and recipe. */
  restaurantOn?: boolean;
  /** The recipe card: a restaurant-type shop's dishes, a salon's or a clinic's service consumables (lib/recipes/recipe-access.ts). */
  recipesOn?: boolean;
  kioskEnabled?: boolean;
  /** Show the kiosk visibility control when kiosk ordering or the restaurant module is enabled. */
  kioskOrdering?: boolean;
  /** BT port wave 4: the shop sells on installments (electronics_installments): the "Sell on installments" switch shows. */
  installmentsOn?: boolean;
};

/** What the product and category forms show of Settings → Loyalty. */
export type ProductFormLoyalty = {
  enabled: boolean;
  /** All products' %. */
  earnPercent: number;
  earnOnServices: boolean;
  valuePerPoint: number;
};
