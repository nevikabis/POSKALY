import "server-only";

import { and, asc, eq, exists, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { containsText, startsWithText } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { locations, productComboItems, productCombos, products, productVariants, stockLevels, units } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { comboPartLimits, combosMakeableAcross, type ComboAvailabilityPart } from "@/lib/products/combo-availability";
import { comboItemKey, comboItemsListTotal, type ComboPartFacts } from "@/lib/products/combo-validation";
import { resolveItemCost } from "@/lib/products/item-cost";
import { COMBO_PART_KINDS, type ProductKind, type ProductStatus } from "@/lib/products/product-kinds";
import { loadProducts, type ProductComboRecord, type ProductRecord } from "@/lib/products/product-record";
import { comboCostTotal, percentOffPrice, type ComboPriceMode } from "@/lib/sales/combo-pricing";

/**
 * What the catalogue reads about combos besides the combo itself
 * (docs/COMBO_PLAN.md §4.2, §4.7): the parts a combo names, as the validator
 * and the editor need them; which combos hold a product (the delete and edit
 * guards, P11); how many of each combo the shelves allow and what is wrong
 * with it, for the product list; and a percent-off combo's price, worked out
 * again when a part's price moves. The product service writes the combos
 * themselves (lib/products/product-store.ts).
 */

const idOf = (value: unknown) => String(value).toLowerCase();

/** Units by id, as a part's quantity is checked and shown in them. */
async function unitsById(ids: ReadonlyArray<string | null>, executor: Executor) {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map<string, { symbol: string; decimals: number }>();
  const rows = await executor.select({ _id: units._id, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, wanted));
  return new Map(rows.map((row) => [row._id, { symbol: row.symbol, decimals: row.decimals }]));
}

function factsOf(product: ProductRecord, unit: { decimals: number } | undefined): ComboPartFacts {
  return {
    productId: product._id,
    name: product.name,
    kind: product.kind,
    status: product.status,
    price: product.price,
    unitDecimals: unit?.decimals ?? 0,
    variants: product.variants.map((variant) => ({ _id: variant._id, name: variant.name, price: variant.price })),
  };
}

/** The products a combo's items name, as lib/products/combo-validation.ts reads them; a missing one is absent. */
export async function readComboPartFacts(items: ReadonlyArray<{ productId: string }>, executor: Executor = db): Promise<Map<string, ComboPartFacts>> {
  const parts = await loadProducts(items.map((item) => idOf(item.productId)), executor);
  const unitOf = await unitsById(parts.map((part) => part.unitId), executor);
  return new Map(parts.map((part) => [part._id, factsOf(part, part.unitId ? unitOf.get(part.unitId) : undefined)]));
}

/** A combo that holds a product, for a refusal ("in the combo Family Pack"). */
export interface ComboHolder {
  _id: string;
  name: string;
}

/** The combos holding this product (any of its variants), or, given one, that variant. */
export async function combosHolding(productId: string, executor: Executor = db, variantId?: string | null): Promise<ComboHolder[]> {
  return executor
    .selectDistinct({ _id: products._id, name: products.name })
    .from(productComboItems)
    .innerJoin(products, eq(products._id, productComboItems.comboProductId))
    .where(and(eq(productComboItems.productId, idOf(productId)), variantId ? eq(productComboItems.variantId, idOf(variantId)) : undefined))
    .orderBy(asc(products.name), asc(products._id))
    .limit(20);
}

/** "Family Pack", or "Family Pack", "Soap 3-pack" and 2 more: the combos a refusal names. */
export function comboNames(holders: readonly ComboHolder[]): string {
  const named = holders.slice(0, 2).map((holder) => `"${holder.name}"`);
  const more = holders.length - named.length;
  return more > 0 ? `${named.join(", ")} and ${more} more` : named.join(" and ");
}

/** The quantities a combo holds of this product, by item: the unit guard's figures. */
export async function comboQuantitiesOf(productId: string, executor: Executor = db): Promise<Array<{ comboProductId: string; qty: number }>> {
  return executor
    .select({ comboProductId: productComboItems.comboProductId, qty: productComboItems.qty })
    .from(productComboItems)
    .where(eq(productComboItems.productId, idOf(productId)));
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

/** One part as the editor shows it. */
export interface ComboItemDetail {
  productId: string;
  variantId: string | null;
  qty: number;
  /** "Oil / 2 L" for a variant, the product's name otherwise. */
  name: string;
  sku?: string;
  kind: ProductKind;
  status: ProductStatus;
  unit: { symbol: string; decimals: number } | null;
  /** One unit's list price. */
  price: number;
  /** One unit's cost; only for `products.view_cost`, absent when unknown. */
  cost?: number;
}

export interface ComboDetail {
  priceMode: ComboPriceMode;
  percentOff?: number;
  items: ComboItemDetail[];
}

function itemDetail(
  item: { productId: string; variantId: string | null; qty: number },
  part: ProductRecord | undefined,
  unit: { symbol: string; decimals: number } | undefined,
  canViewCost: boolean,
): ComboItemDetail {
  const variant = item.variantId ? part?.variants.find((entry) => entry._id === item.variantId) : undefined;
  const cost = part ? resolveItemCost({ product: part, variant }) : undefined;
  return {
    productId: item.productId,
    variantId: item.variantId,
    qty: item.qty,
    name: part ? (variant ? `${part.name} / ${variant.name}` : part.name) : "",
    ...((variant?.sku ?? part?.sku) ? { sku: variant?.sku ?? part?.sku } : {}),
    kind: part?.kind ?? "stock",
    status: part?.status ?? "archived",
    unit: unit ?? null,
    price: variant ? variant.price : (part?.price ?? 0),
    ...(canViewCost && typeof cost === "number" ? { cost } : {}),
  };
}

/** A combo as the editor reads it: its parts with their names, units and prices (and costs, for who may see them). */
export async function comboDetailOf(combo: ProductComboRecord, options: { canViewCost?: boolean } = {}): Promise<ComboDetail> {
  const parts = await loadProducts(combo.items.map((item) => item.productId));
  const byId = new Map(parts.map((part) => [part._id, part]));
  const unitOf = await unitsById(parts.map((part) => part.unitId), db);
  return {
    priceMode: combo.priceMode,
    ...(combo.percentOff !== undefined ? { percentOff: combo.percentOff } : {}),
    items: combo.items.map((item) => {
      const part = byId.get(item.productId);
      return itemDetail(item, part, part?.unitId ? unitOf.get(part.unitId) : undefined, options.canViewCost === true);
    }),
  };
}

/**
 * What can go in a combo, for the editor's picker: goods and services not
 * archived, matched by name, SKU or barcode, one entry per variant. One unit
 * of each, for the editor to set the quantity.
 */
export async function searchComboParts(search: string, options: { canViewCost?: boolean; limit?: number; excludeId?: string | null } = {}): Promise<ComboItemDetail[]> {
  const text = search.trim();
  const code = normalizeLookupCode(text);
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const rows = await db
    .select({ _id: products._id })
    .from(products)
    .where(
      and(
        inArray(products.kind, [...COMBO_PART_KINDS]),
        ne(products.status, "archived"),
        options.excludeId ? ne(products._id, idOf(options.excludeId)) : undefined,
        text
          ? or(
              containsText(products.name, text),
              ...(code
                ? [
                    startsWithText(products.skuNormalized, code),
                    eq(products.barcodeNormalized, code),
                    exists(
                      db
                        .select({ one: sql`1` })
                        .from(productVariants)
                        .where(
                          and(
                            eq(productVariants.productId, products._id),
                            or(startsWithText(productVariants.skuNormalized, code), eq(productVariants.barcodeNormalized, code)),
                          ),
                        ),
                    ),
                  ]
                : []),
            )
          : undefined,
      ),
    )
    .orderBy(asc(products.name), asc(products._id))
    .limit(limit);
  const found = await loadProducts(rows.map((row) => row._id));
  const byId = new Map(found.map((product) => [product._id, product]));
  const unitOf = await unitsById(found.map((product) => product.unitId), db);
  return rows.flatMap(({ _id }) => {
    const product = byId.get(_id);
    if (!product) return [];
    const unit = product.unitId ? unitOf.get(product.unitId) : undefined;
    const variants = product.variants.length > 0 ? product.variants.map((variant) => variant._id) : [null];
    return variants.map((variantId) => itemDetail({ productId: product._id, variantId, qty: 1 }, product, unit, options.canViewCost === true));
  });
}

// ---------------------------------------------------------------------------
// The product list
// ---------------------------------------------------------------------------

/** What the product list warns about on a combo (§4.7). */
export type ComboWarning = "part_not_sold" | "price_above_parts" | "loss";

export interface ComboListFacts {
  /** Combos the shelves allow at the viewer's branches, added up; null when stock limits none of the parts. */
  canMake: number | null;
  /** The parts bought separately today, one combo's worth. */
  listTotal: number;
  /** What one combo sells at today: a fixed price never above `listTotal` (P5), a percent off from today's parts. */
  price: number;
  warnings: ComboWarning[];
}

/** The branches that keep stock, within the viewer's (null: every one). */
async function stockBranches(locationIds: readonly string[] | null): Promise<string[]> {
  const rows = await db
    .select({ _id: locations._id })
    .from(locations)
    .where(
      and(
        eq(locations.isActive, true),
        ne(locations.stocksInventory, false),
        locationIds === null ? undefined : inArray(locations._id, locationIds.map(idOf)),
      ),
    );
  return rows.map((row) => row._id);
}

/**
 * For the combos on a list page: how many each branch's shelves allow
 * (added up over the viewer's branches), and the warnings: a part no longer
 * sold (it stops the combo: P11), a fixed price above the parts' total today
 * (P5: it sells at their total), and a price below what the parts cost (only
 * for who may see cost).
 */
export async function comboListFacts(
  combos: ReadonlyArray<{ _id: string; price: number }>,
  options: { locationIds?: readonly string[] | null; canViewCost?: boolean; currency: string },
): Promise<Map<string, ComboListFacts>> {
  if (combos.length === 0) return new Map();
  const records = new Map((await loadProducts(combos.map((combo) => combo._id))).map((record) => [record._id, record]));
  const partIds = [...new Set([...records.values()].flatMap((record) => record.combo?.items.map((item) => item.productId) ?? []))];
  const parts = await loadProducts(partIds);
  const partById = new Map(parts.map((part) => [part._id, part]));
  const facts = new Map(parts.map((part) => [part._id, factsOf(part, undefined)]));
  const branches = partIds.length > 0 ? await stockBranches(options.locationIds ?? null) : [];
  const levels =
    partIds.length > 0 && branches.length > 0
      ? await db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand })
          .from(stockLevels)
          .where(and(inArray(stockLevels.productId, partIds), inArray(stockLevels.locationId, branches)))
      : [];
  const onHand = new Map(levels.map((level) => [`${comboItemKey(level)}@${level.locationId}`, level.onHand]));

  const out = new Map<string, ComboListFacts>();
  for (const { _id, price } of combos) {
    const combo = records.get(_id)?.combo;
    if (!combo) continue;
    const partsOf = (location: string | null): ComboAvailabilityPart[] =>
      combo.items.map((item) => {
        const part = partById.get(item.productId);
        return {
          qtyEach: item.qty,
          available: location ? (onHand.get(`${comboItemKey(item)}@${location}`) ?? 0) : 0,
          limits: comboPartLimits(part),
          sellable: part?.status === "active",
        };
      });
    const canMake = combosMakeableAcross(branches.map(partsOf), partsOf(null));
    const listTotal = comboItemsListTotal(combo.items, facts, options.currency);
    const charged = combo.priceMode === "percent_off" ? percentOffPrice(listTotal, combo.percentOff ?? 0, options.currency) : Math.min(price, listTotal);
    const warnings: ComboWarning[] = [];
    if (combo.items.some((item) => partById.get(item.productId)?.status !== "active")) warnings.push("part_not_sold");
    if (combo.priceMode === "fixed" && price > listTotal) warnings.push("price_above_parts");
    if (options.canViewCost) {
      const cost = comboCostTotal(
        combo.items.map((item) => {
          const part = partById.get(item.productId);
          const variant = item.variantId ? part?.variants.find((entry) => entry._id === item.variantId) : undefined;
          return { unitCost: part ? resolveItemCost({ product: part, variant }) : undefined, qtyEach: item.qty };
        }),
      );
      if (cost !== null && charged < cost) warnings.push("loss");
    }
    out.set(_id, { canMake, listTotal, price: charged, warnings });
  }
  return out;
}

/**
 * The list's "in stock" filter for a combo (lib/products/product-service.ts
 * `availableStock`), the SQL form of {@link comboListFacts}' `canMake`: every
 * part still sold, and either no part whose stock limits it or one branch
 * (of the viewer's, when `locationIds` is given) holding enough of each.
 */
export function comboCanBeMade(locationIds: readonly string[] | null): SQL {
  const limiting = sql`p.kind = 'stock' and p.track_stock and not p.allow_negative`;
  const branches = locationIds === null ? sql`` : sql` and l.id in (${sql.join(locationIds.map((id) => sql`${idOf(id)}`), sql`, `)})`;
  const scoped = locationIds !== null && locationIds.length === 0;
  return sql`(
    not exists (
      select 1 from ${productComboItems} i join ${products} p on p.id = i.product_id
      where i.combo_product_id = ${products._id} and p.status <> 'active'
    )
    and (
      not exists (
        select 1 from ${productComboItems} i join ${products} p on p.id = i.product_id
        where i.combo_product_id = ${products._id} and ${limiting}
      )
      or ${scoped ? sql`false` : sql`exists (
        select 1 from ${locations} l
        where l.is_active and l.stocks_inventory${branches}
          and not exists (
            select 1 from ${productComboItems} i
            join ${products} p on p.id = i.product_id
            left join ${stockLevels} s on s.product_id = i.product_id and s.variant_id is not distinct from i.variant_id and s.location_id = l.id
            where i.combo_product_id = ${products._id} and ${limiting} and coalesce(s.on_hand, 0) < i.qty
          )
      )`}
    )
  )`;
}

// ---------------------------------------------------------------------------
// Percent-off prices
// ---------------------------------------------------------------------------

/**
 * A percent-off combo sells at its parts' price today less its percent; its
 * `products.price` is that figure as last worked out, for the lists and the
 * labels. When a part's price moves, the combos holding it are worked out
 * again here. The combo's `updated_at` stays: the figure is derived, and an
 * editor open on the combo must not be turned stale by it.
 */
export async function refreshPercentOffCombos(partIds: readonly string[]): Promise<void> {
  if (partIds.length === 0) return;
  const holders = await db
    .selectDistinct({ comboProductId: productComboItems.comboProductId })
    .from(productComboItems)
    .innerJoin(productCombos, eq(productCombos.productId, productComboItems.comboProductId))
    .where(and(inArray(productComboItems.productId, partIds.map(idOf)), eq(productCombos.priceMode, "percent_off")));
  if (holders.length === 0) return;
  const currency = (await getSettingsLean()).general?.defaultCurrency || "USD";
  const combos = await loadProducts(holders.map((row) => row.comboProductId));
  for (const combo of combos) {
    if (!combo.combo || combo.combo.priceMode !== "percent_off") continue;
    const price = await percentOffComboPrice(combo.combo, currency);
    if (price === combo.price) continue;
    await db.execute(
      sql`update ${products} set price = ${price}, price_range_min = ${price}, price_range_max = ${price} where id = ${combo._id}`,
    );
  }
}

/** What a percent-off combo costs today, from its parts' list prices. */
export async function percentOffComboPrice(combo: ProductComboRecord, currency: string, executor: Executor = db): Promise<number> {
  const facts = await readComboPartFacts(combo.items, executor);
  return percentOffPrice(comboItemsListTotal(combo.items, facts, currency), combo.percentOff ?? 0, currency);
}
