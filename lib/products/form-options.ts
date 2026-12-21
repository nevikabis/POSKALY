import "server-only";

import { asc, desc, eq } from "drizzle-orm";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { normalizeGroupDiscountPercent } from "@/lib/customers/group-pricing";
import { db } from "@/lib/pg/client";
import {
  brands as brandsTable,
  categories as categoriesTable,
  customerGroups as customerGroupsTable,
  locations as locationsTable,
  suppliers as suppliersTable,
  taxGroupComponents,
  taxGroups as taxGroupsTable,
  taxRates as taxRatesTable,
  units as unitsTable,
} from "@/lib/pg/schema";
import { effectiveRate, fractionToPercent, percentToFraction } from "@/lib/tax/tax-groups";
import { rateInForce } from "@/lib/tax/tax-schedule";
import { readTaxSettings } from "@/lib/tax/tax-settings";
import type { ProductFormCategory, ProductFormLoyalty, ProductFormOptions } from "@/lib/products/form-options-types";
import { isEarnPercent } from "@/lib/loyalty/earn-rates";
import { giftCardsSwitchedOn } from "@/lib/settings/sections/gift-cards";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { hasFeature } from "@/lib/business-type";
import { recipesOffered } from "@/lib/recipes/recipe-access";

/** Settings → Loyalty as the product and category forms read it. */
function loyaltyFormOptions(raw: unknown): ProductFormLoyalty {
  const loyalty = normalizeLoyaltySettings(raw);
  return { enabled: loyalty.enabled, earnPercent: loyalty.earnPercent, earnOnServices: loyalty.earnOnServices, valuePerPoint: loyalty.valuePerPoint };
}

export type * from "@/lib/products/form-options-types";

/**
 * Reference data the product editor needs before it can render a usable form
 * — the category tree, brands, units, tax groups and suppliers — in one
 * projected payload, as main-app collected its editor's five requests into
 * one. Active entries only: a switched-off brand is not offered for a new
 * choice (a product already on it keeps it).
 */

type LeanCategory = {
  _id: unknown;
  name?: string;
  slug?: string;
  parentId?: unknown;
  taxGroupId?: unknown;
  loyaltyEarnPercent?: unknown;
  options?: unknown;
};

/**
 * Decorate a flat category list with `path` (ancestor names ending in self) and
 * `isLeaf`. The picker uses `path` for breadcrumbs; every level takes products.
 */
function decorateCategories(categories: LeanCategory[]): ProductFormCategory[] {
  const byId = new Map(categories.map((c) => [String(c._id), c]));
  const childCount = new Map<string, number>();
  for (const c of categories) {
    if (!c.parentId) continue;
    const key = String(c.parentId);
    childCount.set(key, (childCount.get(key) || 0) + 1);
  }

  const pathCache = new Map<string, string[]>();
  function pathFor(id: string): string[] {
    const cached = pathCache.get(id);
    if (cached) return cached;
    const cat = byId.get(id);
    if (!cat) return [];
    // Seed the cache before recursing so a cyclic parentId can't loop forever.
    pathCache.set(id, []);
    const parent = cat.parentId ? pathFor(String(cat.parentId)) : [];
    const result = [...parent, String(cat.name ?? "")];
    pathCache.set(id, result);
    return result;
  }

  return categories.map((c) => {
    const id = String(c._id);
    const rawOptions = Array.isArray(c.options) ? c.options : [];
    return {
      _id: id,
      name: String(c.name ?? ""),
      slug: String(c.slug ?? ""),
      parentId: c.parentId ? String(c.parentId) : null,
      path: pathFor(id),
      isLeaf: !childCount.get(id),
      taxGroupId: c.taxGroupId ? String(c.taxGroupId) : null,
      loyaltyEarnPercent: isEarnPercent(c.loyaltyEarnPercent) ? c.loyaltyEarnPercent : null,
      options: rawOptions.map((option: { name?: unknown; position?: unknown; values?: unknown }) => ({
        name: String(option.name ?? ""),
        position: typeof option.position === "number" ? option.position : undefined,
        values: (Array.isArray(option.values) ? option.values : []).map(
          (value: { value?: unknown; colorCode?: unknown; position?: unknown }) => ({
            value: String(value.value ?? ""),
            colorCode: typeof value.colorCode === "string" ? value.colorCode : undefined,
            position: typeof value.position === "number" ? value.position : undefined,
          }),
        ),
      })),
    };
  });
}

export async function getProductFormOptions(): Promise<ProductFormOptions> {
  const [categories, brands, units, groups, components, rates, settings, suppliers, branches, customerGroups] = await Promise.all([
    db
      .select({
        _id: categoriesTable._id,
        name: categoriesTable.name,
        slug: categoriesTable.slug,
        parentId: categoriesTable.parentId,
        taxGroupId: categoriesTable.taxGroupId,
        loyaltyEarnPercent: categoriesTable.loyaltyEarnPercent,
        options: categoriesTable.options,
      })
      .from(categoriesTable)
      .where(eq(categoriesTable.isActive, true))
      .orderBy(asc(categoriesTable.order), asc(categoriesTable.name)),
    db
      .select({ _id: brandsTable._id, name: brandsTable.name })
      .from(brandsTable)
      .where(eq(brandsTable.isActive, true))
      .orderBy(asc(brandsTable.order), asc(brandsTable.name)),
    db
      .select({ _id: unitsTable._id, name: unitsTable.name, symbol: unitsTable.symbol, decimals: unitsTable.decimals })
      .from(unitsTable)
      .where(eq(unitsTable.isActive, true))
      .orderBy(asc(unitsTable.name)),
    db
      .select({ _id: taxGroupsTable._id, name: taxGroupsTable.name, code: taxGroupsTable.code })
      .from(taxGroupsTable)
      .where(eq(taxGroupsTable.isActive, true))
      .orderBy(asc(taxGroupsTable.name)),
    db
      .select({ taxGroupId: taxGroupComponents.taxGroupId, rateId: taxGroupComponents.rateId, compound: taxGroupComponents.compound })
      .from(taxGroupComponents)
      .orderBy(asc(taxGroupComponents.taxGroupId), asc(taxGroupComponents.position)),
    db
      .select({ _id: taxRatesTable._id, rate: taxRatesTable.rate, scheduledRate: taxRatesTable.scheduledRate, scheduledFrom: taxRatesTable.scheduledFrom })
      .from(taxRatesTable),
    getSettingsLean(),
    // M3's suppliers.
    db.select({ _id: suppliersTable._id, name: suppliersTable.name }).from(suppliersTable).orderBy(asc(suppliersTable.name)).limit(500),
    db
      .select({ _id: locationsTable._id, name: locationsTable.name, isDefault: locationsTable.isDefault })
      .from(locationsTable)
      .where(eq(locationsTable.isActive, true))
      .orderBy(desc(locationsTable.isDefault), asc(locationsTable.name)),
    // The customer groups a product can be priced for (lib/customers/group-pricing.ts).
    db
      .select({ _id: customerGroupsTable._id, name: customerGroupsTable.name, discountPercent: customerGroupsTable.discountPercent })
      .from(customerGroupsTable)
      .orderBy(asc(customerGroupsTable.nameKey)),
  ]);
  const componentsOf = new Map<string, Array<{ rateId: string; compound: boolean }>>();
  for (const { taxGroupId, ...component } of components) {
    componentsOf.set(taxGroupId, [...(componentsOf.get(taxGroupId) ?? []), component]);
  }
  // The rate in force today: a change set ahead counts once it has started.
  const rateById = new Map(rates.map((rate) => [String(rate._id), percentToFraction(rateInForce(rate))]));

  const kioskEnabled = normalizePosSettings(settings?.pos).kiosk.enabled;
  return {
    categories: decorateCategories(categories),
    brands: brands.map((brand) => ({ _id: String(brand._id), name: brand.name })),
    units: units.map((unit) => ({ _id: String(unit._id), name: unit.name, symbol: unit.symbol, decimals: unit.decimals })),
    taxGroups: groups.map((group) => ({
      _id: String(group._id),
      name: group.name,
      ...(group.code ? { code: group.code } : {}),
      rate: fractionToPercent(
        effectiveRate({
          components: (componentsOf.get(group._id) ?? []).map((component) => ({
            rateId: String(component.rateId),
            name: "",
            rate: rateById.get(String(component.rateId)) ?? 0,
            compound: Boolean(component.compound),
          })),
        }),
      ),
    })),
    suppliers: suppliers.map((supplier) => ({ _id: String(supplier._id), name: String(supplier.name ?? "") })),
    defaultTaxGroupId: readTaxSettings(settings?.tax).defaultTaxGroupId ?? null,
    pricesIncludeTax: settings?.general?.pricesIncludeTax === true,
    branches: branches.map((branch) => ({ _id: String(branch._id), name: branch.name, isDefault: branch.isDefault === true })),
    customerGroups: customerGroups.map((group) => ({ _id: String(group._id), name: group.name, discountPercent: normalizeGroupDiscountPercent(group.discountPercent) })),
    loyalty: loyaltyFormOptions(settings?.loyalty),
    giftCards: giftCardsSwitchedOn(settings?.giftCards),
    kioskEnabled,
    kioskOrdering: kioskEnabled || (restaurantSwitchedOn(settings?.restaurant) && (await hasFeature("restaurant"))),
    appointmentsOn: await hasFeature("appointments.booking"),
    restaurantOn: await hasFeature("restaurant"),
    recipesOn: await recipesOffered(),
    installmentsOn: await hasFeature("installments"),
  };
}
