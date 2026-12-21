import "server-only";

import { withMedicines } from "@/lib/pharmacy/medicine-catalog";
import { medicinesOn } from "@/lib/pharmacy/medicine-access";
import { medicineMatches } from "@/lib/pharmacy/medicine-profiles";

import { and, asc, eq, exists, gt, inArray, ne, not, or, sql, type SQL } from "drizzle-orm";
import { byBytes } from "@/lib/access/pg-helpers";
import { isValidId } from "@/lib/ids";
import { expandCategoryIdsWithDescendants } from "@/lib/catalog/category-tree";
import { giftCardsOn } from "@/lib/gift-cards/gift-card-switch";
import { containsText, storedId } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { brands, categories, locations, membershipPlans, packagePlans, productAvailableAt, products, productVariants, stockLevels, units } from "@/lib/pg/schema";
// rst-t2: the schema's products under another name where a list of POS products is called `products`.
import { products as productsTable } from "@/lib/pg/schema";
import type { POSCategory, POSComboPart, POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { comboPartLimits, combosMakeable } from "@/lib/products/combo-availability";
import { kindFitsInCombo } from "@/lib/products/product-kinds";
import { priceCombo } from "@/lib/sales/combo-pricing";
import { orderCategoriesByUse } from "@/lib/pos/category-order";
import { categoryUseAt } from "@/lib/pos/category-use";
import { MAX_POS_PRODUCT_PAGE_SIZE, POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";
import { branchPriceOf, isSoldAt } from "@/lib/products/branch-catalog";
import { itemGroupPrices } from "@/lib/customers/group-pricing";
import { PIECE_UNIT } from "@/lib/products/product-read";
import { loadProducts, type ProductRecord } from "@/lib/products/product-record";
import { productAllowsOversell, productTracksStock } from "@/lib/products/stock-policy";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { branchTaxDefaults, loadTaxTables, type TaxTables } from "@/lib/tax/tax-data";
import { resolveProductTaxGroupId } from "@/lib/tax/tax-resolution";
import { imeiSlotsOf } from "@/lib/electronics/device-profiles";
import { hasFeature } from "@/lib/business-type";
import { modifierGroupsOfProducts } from "@/lib/restaurant/modifiers";
import { withPackUnits } from "@/lib/pack-units/pack-unit-catalog"; // Posmic CG-37 (D-490)
import { specSearchConditions } from "@/lib/specs/spec-search"; // Posmic BT A shared (D-774)
import { partNumberSearchConditions } from "@/lib/auto-parts/numbers/part-number-search"; // Posmic BT HP2 (D-750)

/**
 * The register's catalogue (main-app's `listPOSProducts`, re-homed on M1's
 * products and I1's stock levels): what this till may sell, with each
 * product's stock at the till's branch and its effective tax group there.
 * Shared by `GET /api/pos/products` (search, filter), the offline snapshot
 * pull (`paged`) and the held-sale re-check (`ids`), so all three agree.
 *
 * The query picks the ids (lib/pg/schema/catalog.ts); each product then
 * comes back whole, as the catalogue reads it (lib/products/product-record.ts).
 */

export type POSStockStatusFilter = "all" | "in_stock" | "out_of_stock";

export interface POSProductListParams {
  locationId: string;
  search?: string;
  categoryId?: string;
  stockStatus?: POSStockStatusFilter;
  limit?: number;
  /** Re-read a known basket instead of searching (a held sale resumed). */
  ids?: string[];
  includeCategories?: boolean;
  /** Page the whole sellable catalogue by `_id` for the offline snapshot. */
  paged?: boolean;
  cursor?: string;
  /**
   * The grid's lazy loading: skip this many rows of the name-ordered list and
   * read one page. A page may hold fewer products than it read (the stock
   * filter drops some); `nextOffset` says where the next page starts.
   */
  offset?: number;
}

export interface POSProductListResult {
  products: POSProduct[];
  categories: POSCategory[];
  nextCursor?: string;
  /** Set while the name-ordered list may hold more rows past this page. */
  nextOffset?: number;
}

/** What the till reads of a product record: the list's own reads and the scanner's candidates (lib/products/barcode-candidates.ts) both give it. */
type ProductRow = Pick<
  ProductRecord,
  "_id" | "name" | "size" | "kind" | "status" | "sku" | "barcode" | "price" | "comparePrice" | "images" | "categoryId" | "unitId" | "taxGroupId" | "chargeTax" | "trackStock" | "allowNegative" | "variants" | "options"
> &
  Partial<Pick<ProductRecord, "availableAt" | "branchPrices" | "groupPrices" | "combo" | "scaleCode" | "trackSerials" | "warrantyMonths" | "installmentEligible" | "brandId">>;

/** The item's customer group prices, only when it has some (the till prices for a customer with them, offline too). */
function groupPriceFields(row: ProductRow, variantId: string | null) {
  if (row.kind === "gift_card" || !row.groupPrices?.length) return {};
  const groupPrices = itemGroupPrices(row, variantId);
  return groupPrices.length > 0 ? { groupPrices } : {};
}

/** The branch's own price when it sets one (lib/products/branch-catalog.ts), else the catalogue's. */
function priceFields(here: { price: number; comparePrice?: number } | null, price: number, comparePrice: number | undefined) {
  const compare = here ? here.comparePrice : comparePrice;
  return { price: here ? here.price : price, ...(compare !== undefined ? { comparePrice: compare } : {}) };
}

function sellable(product: POSProduct): boolean {
  // A combo keeps no stock: its parts' shelves say whether one can be made.
  if (product.combo) return product.combo.canMake === null || product.combo.canMake > 0;
  if (productAllowsOversell(product)) return true;
  return product.stock > 0;
}

export function matchesPOSStockStatus(product: POSProduct, status: POSStockStatusFilter): boolean {
  if (status === "all") return true;
  return status === "in_stock" ? sellable(product) : !sellable(product);
}

/**
 * Turns product rows into till products with the branch's stock, its prices
 * and the resolved tax group. A row the branch does not sell is left out.
 */
export async function toPOSProducts(
  allRows: ProductRow[],
  options: { locationId: string; tables?: TaxTables },
): Promise<POSProduct[]> {
  const rows = allRows.filter((row) => isSoldAt(row, options.locationId));
  if (rows.length === 0) return [];
  const tables = options.tables ?? (await loadTaxTables());
  // The branch's default, the business's, and the branch's overrides (G14).
  const defaults = await branchTaxDefaults(options.locationId, tables);
  // Kiosk mode: a branch without stock shows the shelves it sells from (its tax stays its own).
  const stockAt = await stockLocationOf(options.locationId);
  const ids = [...new Set(rows.map((row) => String(row._id)))];
  const unitIds = [...new Set(rows.map((row) => row.unitId).filter(Boolean).map(String))];
  const serialProducts = rows.filter((row) => row.trackSerials).map((row) => String(row._id));
  const [levels, unitRows, imeisById] = await Promise.all([
    db
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
      .from(stockLevels)
      .where(and(eq(stockLevels.locationId, storedId(stockAt)), inArray(stockLevels.productId, ids))),
    unitIds.length > 0
      ? db.select({ _id: units._id, name: units.name, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, unitIds))
      : Promise.resolve([] as Array<{ _id: string; name: string; symbol: string; decimals: number }>),
    imeiSlotsOf(db, serialProducts),
  ]);
  const onHand = new Map(levels.map((level) => [`${level.productId}:${level.variantId ?? ""}`, level.onHand]));
  const unitById = new Map(unitRows.map((unit) => [unit._id, unit]));
  const products = rows.map((row): POSProduct => {
    const id = String(row._id);
    const tracks = productTracksStock(row);
    const variants: POSVariant[] = (row.variants ?? []).map((variant) => ({
      _id: String(variant._id),
      name: variant.name,
      ...(variant.sku ? { sku: variant.sku } : {}),
      ...(variant.barcode ? { barcode: variant.barcode } : {}),
      ...priceFields(branchPriceOf(row, String(variant._id), options.locationId), variant.price, variant.comparePrice),
      ...groupPriceFields(row, String(variant._id)),
      stock: tracks ? (onHand.get(`${id}:${String(variant._id)}`) ?? 0) : 0,
      ...(variant.image ? { image: variant.image } : {}),
      optionValues: (variant.optionValues ?? []).map((value) => ({ optionId: String(value.optionId), value: value.value })),
    }));
    const unit = row.unitId ? unitById.get(String(row.unitId)) : undefined;
    const stock = variants.length > 0 ? variants.reduce((sum, variant) => sum + variant.stock, 0) : tracks ? (onHand.get(`${id}:`) ?? 0) : 0;
    return {
      _id: id,
      name: row.name,
      ...(row.size ? { size: row.size } : {}),
      kind: row.kind ?? "stock",
      // With variants, the cheapest of them as this branch prices them (what the tile prints).
      ...(variants.length > 0
        ? { price: Math.min(...variants.map((variant) => variant.price)), ...(row.comparePrice !== undefined ? { comparePrice: row.comparePrice } : {}) }
        : priceFields(branchPriceOf(row, null, options.locationId), row.price, row.comparePrice)),
      ...(variants.length > 0 ? {} : groupPriceFields(row, null)),
      images: (row.images ?? []).filter((image): image is string => typeof image === "string"),
      ...(row.sku ? { sku: row.sku } : {}),
      ...(row.barcode ? { barcode: row.barcode } : {}),
      // CRM 2 P44: an offline scan reads the scale label against it.
      ...(row.scaleCode ? { scaleCode: row.scaleCode } : {}),
      // CRM 2 P36 (X2-B): the till asks for one serial per unit sold.
      ...(row.trackSerials ? { trackSerials: true as const, ...(row.warrantyMonths ? { warrantyMonths: row.warrantyMonths } : {}) } : {}),
      // BT port wave 4: the till offers installments only on these.
      ...(imeisById.has(id) ? { imeiSlots: imeisById.get(id) } : {}),
      ...(row.installmentEligible ? { installmentEligible: true } : {}),
      stock,
      categoryId: row.categoryId ? String(row.categoryId) : null,
      unit: unit ? { name: unit.name, symbol: unit.symbol, decimals: unit.decimals } : { name: PIECE_UNIT.name, symbol: PIECE_UNIT.symbol, decimals: PIECE_UNIT.decimals },
      variants,
      ...(row.options?.length
        ? { options: row.options.map((option) => ({ _id: String(option._id), name: option.name, values: option.values.map((value) => ({ _id: String(value._id), value: value.value })) })) }
        : {}),
      trackStock: row.trackStock !== false,
      allowNegative: row.allowNegative === true,
      chargeTax: row.chargeTax !== false,
      taxGroupId: resolveProductTaxGroupId(row, tables.categories, defaults),
    };
  });
  const combos = rows.filter((row) => row.kind === "combo");
  // BT port wave 1 (pharmacy): each medicine's line, marks and look-alikes; none outside a pharmacy.
  // BT port wave 8: a restaurant type's modifier groups. Posmic CG-37 (D-490): the packs each is sold in.
  return withPlanKinds(withBrands(
    rows,
    await withPackUnits(
      await withModifierGroups(
        await withMedicines(
          await withStockElsewhere(
            combos.length > 0 ? await withCombos(products, combos, { locationId: options.locationId, stockAt, tables, defaults }) : products,
            stockAt,
          ),
        ),
      ),
    ),
  ));
}

/**
 * Gym & Club fixes (B6): a service that sells a membership or a package plan says so, so the till asks for the customer before
 * the payment opens (the sale hook refuses a plan sold to nobody). A shop without plans reads nothing more.
 */
async function withPlanKinds(pending: Promise<POSProduct[]>): Promise<POSProduct[]> {
  const products = await pending;
  const ids = products.filter((product) => product.kind === "service").map((product) => product._id);
  if (ids.length === 0) return products;
  const [memberPlans, packages] = await Promise.all([
    db.select({ productId: membershipPlans.productId }).from(membershipPlans).where(inArray(membershipPlans.productId, ids)),
    db.select({ productId: packagePlans.productId }).from(packagePlans).where(inArray(packagePlans.productId, ids)),
  ]);
  if (memberPlans.length === 0 && packages.length === 0) return products;
  const kinds = new Map<string, "membership" | "package">([
    ...packages.flatMap((row) => (row.productId ? [[String(row.productId), "package" as const] as const] : [])),
    ...memberPlans.flatMap((row) => (row.productId ? [[String(row.productId), "membership" as const] as const] : [])),
  ]);
  return products.map((product) => (kinds.has(product._id) ? { ...product, planKind: kinds.get(product._id) } : product));
}

/**
 * Posmic D-836: an auto parts shop's card menu "Product details" names the brand (lib/products/product-profile-facts.ts
 * `tillFacts`). Any other shop reads nothing more.
 */
async function withBrands(rows: readonly ProductRow[], products: POSProduct[]): Promise<POSProduct[]> {
  const brandIds = [...new Set(rows.flatMap((row) => (row.brandId ? [String(row.brandId)] : [])))];
  if (brandIds.length === 0 || !(await hasFeature("autoparts.vehicles"))) return products;
  const named = await db.select({ _id: brands._id, name: brands.name }).from(brands).where(inArray(brands._id, brandIds));
  const nameById = new Map(named.map((brand) => [String(brand._id), brand.name]));
  const brandOf = new Map(rows.flatMap((row) => (row.brandId && nameById.has(String(row.brandId)) ? [[String(row._id), nameById.get(String(row.brandId))!]] : [])));
  return products.map((product) => (brandOf.has(product._id) ? { ...product, brand: brandOf.get(product._id) } : product));
}

/**
 * BT port wave 8 (posmic RST2, D-326): the modifier groups each product offers, with their options on, so the restaurant
 * till asks for them and prices a line as the server will (the product's price plus the options'). A restaurant type's
 * only: any other shop reads nothing more. A gift card and a combo take none.
 */
async function withModifierGroups(products: POSProduct[]): Promise<POSProduct[]> {
  const candidates = products.filter((product) => product.kind !== "gift_card" && product.kind !== "combo");
  if (candidates.length === 0 || !(await hasFeature("restaurant"))) return products;
  const groups = await modifierGroupsOfProducts(candidates.map((product) => product._id));
  // rst-t2: the restaurant card's menu marks, on the till's tiles and lines.
  const markRows = await db
    .select({ id: productsTable._id, allergens: productsTable.allergens, allergenNote: productsTable.allergenNote, dietary: productsTable.dietary })
    .from(productsTable)
    .where(inArray(productsTable._id, products.map((product) => product._id)));
  const marks = new Map(markRows.filter((row) => row.allergens.length || row.dietary.length || row.allergenNote).map((row) => [row.id, row]));
  if (groups.size === 0 && marks.size === 0) return products;
  return products.map((product) => {
    const mark = marks.get(product._id);
    const marked: POSProduct = mark
      ? { ...product, ...(mark.allergens.length ? { allergens: mark.allergens } : {}), ...(mark.dietary.length ? { dietary: mark.dietary } : {}), ...(mark.allergenNote ? { allergenNote: mark.allergenNote } : {}) }
      : product;
    const offered = groups.get(product._id);
    if (!offered?.length || product.kind === "gift_card" || product.kind === "combo") return marked;
    return {
      ...marked,
      modifierGroups: offered.map((group) => ({
        id: group.id,
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        options: group.options.map((option) => ({ id: option.id, name: option.name, priceDelta: option.priceDelta })),
      })),
    };
  });
}

/**
 * A combo's parts at the branch (docs/COMBO_PLAN.md §4.5): each with its
 * price, stock and tax group here, how many combos the shelves allow
 * (lib/products/combo-availability.ts) and one combo's price worked out
 * from them (lib/sales/combo-pricing.ts), as createSale will charge it.
 */
async function withCombos(
  products: POSProduct[],
  combos: ProductRow[],
  options: { locationId: string; stockAt: string; tables: TaxTables; defaults: Awaited<ReturnType<typeof branchTaxDefaults>> },
): Promise<POSProduct[]> {
  const partIds = [...new Set(combos.flatMap((row) => row.combo?.items.map((item) => item.productId) ?? []))];
  const [parts, levels, settings] = await Promise.all([
    loadProducts(partIds),
    partIds.length > 0
      ? db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
          .from(stockLevels)
          .where(and(eq(stockLevels.locationId, storedId(options.stockAt)), inArray(stockLevels.productId, partIds)))
      : Promise.resolve([] as Array<{ productId: string; variantId: string | null; onHand: number }>),
    getSettingsLean(),
  ]);
  const currency = settings.general?.defaultCurrency || "USD";
  const partById = new Map(parts.map((part) => [part._id, part]));
  const onHand = new Map(levels.map((level) => [`${level.productId}:${level.variantId ?? ""}`, level.onHand]));
  const unitIds = [...new Set(parts.map((part) => part.unitId).filter((id): id is string => Boolean(id)))];
  const unitRows = unitIds.length > 0 ? await db.select({ _id: units._id, name: units.name, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, unitIds)) : [];
  const unitById = new Map(unitRows.map((unit) => [unit._id, unit]));
  const comboOf = new Map(combos.map((row) => [String(row._id), row.combo]));

  return products.map((product) => {
    const recipe = comboOf.get(product._id);
    if (!recipe) return product;
    const items: POSComboPart[] = recipe.items.map((item) => {
      const part = partById.get(item.productId);
      const variant = item.variantId ? part?.variants.find((entry) => entry._id === item.variantId) : undefined;
      const unit = part?.unitId ? unitById.get(part.unitId) : undefined;
      const tracks = part ? productTracksStock(part) : false;
      return {
        productId: item.productId,
        variantId: item.variantId,
        name: part ? (variant ? `${part.name} / ${variant.name}` : part.name) : "",
        kind: part?.kind ?? "stock",
        qty: item.qty,
        unit: unit ? { name: unit.name, symbol: unit.symbol, decimals: unit.decimals } : { name: PIECE_UNIT.name, symbol: PIECE_UNIT.symbol, decimals: PIECE_UNIT.decimals },
        price: part ? (branchPriceOf(part, item.variantId, options.locationId)?.price ?? variant?.price ?? part.price) : 0,
        stock: tracks ? (onHand.get(`${item.productId}:${item.variantId ?? ""}`) ?? 0) : 0,
        trackStock: part?.trackStock !== false,
        allowNegative: part?.allowNegative === true,
        chargeTax: part?.chargeTax !== false,
        taxGroupId: part ? resolveProductTaxGroupId(part, options.tables.categories, options.defaults) : null,
        sellable: Boolean(part && part.status === "active" && kindFitsInCombo(part.kind) && isSoldAt(part, options.locationId)),
      };
    });
    const canMake = combosMakeable(
      items.map((item) => ({ qtyEach: item.qty, available: item.stock, limits: comboPartLimits(partById.get(item.productId)), sellable: item.sellable })),
    );
    const pricing = priceCombo({
      mode: recipe.priceMode,
      price: product.price,
      percentOff: recipe.percentOff ?? 0,
      qty: 1,
      parts: items.map((item) => ({ unitPrice: item.price, qtyEach: item.qty })),
      currency,
    });
    return {
      ...product,
      price: pricing.total,
      stock: canMake ?? 0,
      taxGroupId: null,
      combo: {
        priceMode: recipe.priceMode,
        ...(recipe.priceMode === "percent_off" && recipe.percentOff !== undefined ? { percentOff: recipe.percentOff } : {}),
        listTotal: pricing.listTotal,
        canMake,
        items,
      },
    };
  });
}

/**
 * G2 (branch scope audit): for each tracked item the till's branch has none
 * of, the other active stock-holding branches that hold some, most first, so
 * the cashier can say where it is instead of "we have none". Figures only.
 * A failed read leaves the items as they were: the till sells without it.
 */
async function withStockElsewhere(products: POSProduct[], locationId: string): Promise<POSProduct[]> {
  const out = products.filter((product) => product.trackStock && product.kind === "stock" && product.stock <= 0);
  const outVariants = products.filter((product) => product.trackStock && product.kind === "stock" && product.variants.some((variant) => variant.stock <= 0));
  const ids = [...new Set([...out, ...outVariants].map((product) => product._id))];
  if (ids.length === 0) return products;
  try {
    const levels = await db
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand })
      .from(stockLevels)
      .where(and(inArray(stockLevels.productId, ids.map(storedId)), ne(stockLevels.locationId, storedId(locationId)), gt(stockLevels.onHand, 0)));
    if (levels.length === 0) return products;
    const places = await db
      .select({ _id: locations._id, name: locations.name })
      .from(locations)
      .where(
        and(
          inArray(locations._id, [...new Set(levels.map((level) => level.locationId))]),
          eq(locations.isActive, true),
          eq(locations.stocksInventory, true),
        ),
      );
    const nameOf = new Map(places.map((place) => [place._id, place.name]));
    // Per item key (`product:variant`, variant empty for none) and per branch.
    const byItem = new Map<string, Map<string, number>>();
    const byProduct = new Map<string, Map<string, number>>();
    const add = (map: Map<string, Map<string, number>>, key: string, place: string, qty: number) => {
      const branches = map.get(key) ?? new Map<string, number>();
      branches.set(place, (branches.get(place) ?? 0) + qty);
      map.set(key, branches);
    };
    for (const level of levels) {
      const place = String(level.locationId);
      if (!nameOf.has(place)) continue;
      const productId = String(level.productId);
      add(byItem, `${productId}:${level.variantId ? String(level.variantId) : ""}`, place, level.onHand);
      add(byProduct, productId, place, level.onHand);
    }
    const listOf = (branches: Map<string, number> | undefined) =>
      [...(branches ?? new Map<string, number>()).entries()]
        .map(([place, stock]) => ({ locationId: place, name: nameOf.get(place) ?? "", stock: Number(stock.toFixed(6)) }))
        .sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name));
    return products.map((product) => {
      if (!ids.includes(product._id)) return product;
      const variants = product.variants.map((variant) => {
        if (variant.stock > 0) return variant;
        const elsewhere = listOf(byItem.get(`${product._id}:${variant._id}`));
        return elsewhere.length > 0 ? { ...variant, elsewhere } : variant;
      });
      const elsewhere = product.stock <= 0 ? listOf(product.variants.length > 0 ? byProduct.get(product._id) : byItem.get(`${product._id}:`)) : [];
      return { ...product, variants, ...(elsewhere.length > 0 ? { elsewhere } : {}) };
    });
  } catch (error) {
    console.error("Failed to read stock at other branches:", error);
    return products;
  }
}

/**
 * The categories the strip and the rail show: active ones, the most used at
 * this branch first (lib/pos/category-order.ts), then in their own order.
 * With no branch, or the sales out of reach, in their own order alone.
 */
export async function listPOSCategories(locationId?: string): Promise<POSCategory[]> {
  const rows = await db
    .select({ _id: categories._id, name: categories.name, slug: categories.slug, image: categories.image, icon: categories.icon, parentId: categories.parentId })
    .from(categories)
    .where(eq(categories.isActive, true))
    // Names as MongoDB sorted them, byte by byte.
    .orderBy(asc(categories.order), byBytes(categories.name), asc(categories._id));
  const list: POSCategory[] = rows.map((row) => ({
    _id: String(row._id),
    name: row.name,
    slug: row.slug,
    ...(row.image ? { image: row.image } : {}),
    ...(row.icon ? { icon: row.icon } : {}),
    parentId: row.parentId ? String(row.parentId) : null,
  }));
  if (!locationId || !isValidId(locationId)) return list;
  try {
    return orderCategoriesByUse(list, await categoryUseAt(locationId));
  } catch (error) {
    // A ranking is a nicety: never a reason for the till to show no categories.
    console.error("Failed to rank the POS categories by use:", error);
    return list;
  }
}

/**
 * What a branch's till may sell, as conditions on `products`: active; not marked "not for sale" (posmic D-817: a catering
 * package's bill item, the catering event charge); no gift card while gift cards are switched off
 * (the offline snapshot included); and, with a branch, only what that branch sells (lib/products/branch-catalog.ts: no
 * branches listed sells everywhere). `listPOSProducts` and the kitchen's "Mark sold out" search read the same
 * conditions, so the two cannot disagree about what is on sale at a branch.
 */
export async function sellableAtConditions(locationId?: string): Promise<SQL[]> {
  const conditions: SQL[] = [eq(products.status, "active"), eq(products.notForSale, false)];
  // Gift cards switched off (2026-10-27): the till offers no gift card product, offline snapshot included.
  if (!(await giftCardsOn())) conditions.push(ne(products.kind, "gift_card"));
  // Only what this branch sells (lib/products/branch-catalog.ts): no branches listed sells everywhere.
  if (isValidId(locationId)) {
    const listed = (place?: string) =>
      exists(
        db
          .select({ one: sql`1` })
          .from(productAvailableAt)
          .where(and(eq(productAvailableAt.productId, products._id), place ? eq(productAvailableAt.locationId, place) : undefined)),
      );
    conditions.push(or(not(listed()), listed(storedId(locationId)))!);
  }
  return conditions;
}

export async function listPOSProducts(params: POSProductListParams): Promise<POSProductListResult> {
  const { locationId } = params;
  const lookupIds = params.ids?.filter((id) => isValidId(id)) ?? null;
  if (lookupIds && lookupIds.length === 0) return { products: [], categories: [] };
  const pageSize = Math.min(Math.max(1, params.limit ?? POS_PRODUCT_PAGE_SIZE), MAX_POS_PRODUCT_PAGE_SIZE);
  const offset = !lookupIds && !params.paged && typeof params.offset === "number" && Number.isInteger(params.offset) && params.offset >= 0 ? params.offset : undefined;
  const stockStatus = params.stockStatus ?? "all";
  const search = String(params.search ?? "").trim();
  const withCategories = lookupIds ? false : (params.includeCategories ?? !search);

  // A combo is listed with its parts (docs/COMBO_PLAN.md §4.5): the till and the invoice sell one as them.
  const conditions = await sellableAtConditions(locationId);
  if (lookupIds) conditions.push(inArray(products._id, lookupIds.map(storedId)));
  else if (params.cursor && isValidId(params.cursor)) conditions.push(gt(products._id, storedId(params.cursor)));
  if (params.categoryId && !lookupIds && isValidId(params.categoryId)) {
    conditions.push(inArray(products.categoryId, await expandCategoryIdsWithDescendants([storedId(params.categoryId)])));
  }
  if (search && !lookupIds) {
    // Name and SKU contain it in any case; a barcode is the exact code; a variant's the same way.
    conditions.push(
      or(
        containsText(products.name, search),
        containsText(products.sku, search),
        eq(products.barcode, search),
        exists(
          db
            .select({ one: sql`1` })
            .from(productVariants)
            .where(and(eq(productVariants.productId, products._id), or(eq(productVariants.barcode, search), containsText(productVariants.sku, search)))),
        ),
        // Posmic BT T1 Pharmacy (D-757): a pharmacy's medicine, by a generic it holds.
        ...((await medicinesOn()) ? [medicineMatches(products._id, search)] : []),
        // Posmic BT A shared (D-774): a product by a specification value ("10w40", "8gb", "195/65r15"); only with Specifications.
        ...((await hasFeature("spec")) ? await specSearchConditions(products._id, search) : []),
        // Posmic BT HP2 (D-750): a part by its OEM/aftermarket/old number, and the parts that replace it now; only an auto parts shop.
        ...((await hasFeature("autoparts.vehicles")) ? partNumberSearchConditions(products._id, search) : []),
      )!,
    );
  }

  // Paged by id for the offline snapshot; otherwise by name, as MongoDB sorted names (byte by byte).
  const order = params.paged && !lookupIds ? [asc(products._id)] : [byBytes(products.name), asc(products._id)];
  const readRows = async () => {
    const found = await db
      .select({ _id: products._id })
      .from(products)
      .where(and(...conditions))
      .orderBy(...order)
      .limit(lookupIds ? lookupIds.length : stockStatus === "all" || offset !== undefined ? pageSize : Math.max(pageSize, 100))
      .offset(offset ?? 0);
    const byId = new Map((await loadProducts(found.map((row) => row._id))).map((product) => [product._id, product]));
    return { found, rows: found.map((row) => byId.get(row._id)).filter((product) => product !== undefined) };
  };
  const [{ found, rows }, categoryRows, tables] = await Promise.all([
    readRows(),
    withCategories ? listPOSCategories(locationId) : Promise.resolve([] as POSCategory[]),
    loadTaxTables(),
  ]);
  const items = (await toPOSProducts(rows, { locationId, tables }))
    .filter((product) => Boolean(lookupIds) || matchesPOSStockStatus(product, stockStatus))
    .slice(0, lookupIds ? lookupIds.length : pageSize);
  const last = found[found.length - 1];
  return {
    products: items,
    categories: categoryRows,
    nextCursor: params.paged && !lookupIds && found.length >= pageSize && last ? String(last._id) : undefined,
    nextOffset: offset !== undefined && found.length >= pageSize ? offset + found.length : undefined,
  };
}
