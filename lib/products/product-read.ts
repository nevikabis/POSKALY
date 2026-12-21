import "server-only";

import { inArray } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { units as unitsTable } from "@/lib/pg/schema";
import { branchPriceOf, isSoldAt } from "@/lib/products/branch-catalog";
import { itemGroupPrices, type ItemGroupPrice } from "@/lib/customers/group-pricing";
import { resolveItemCost } from "@/lib/products/item-cost";
import type { ProductKind, ProductStatus } from "@/lib/products/product-kinds";
import { loadProducts } from "@/lib/products/product-record";
import { productAllowsOversell, productTracksStock } from "@/lib/products/stock-policy";
import { loadTaxTables, resolveProductTaxGroups, type TaxTables } from "@/lib/tax/tax-data";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * How another module reads what it is about to sell, buy, count or move: a
 * product (and its variant) with its unit, cost and tax group resolved — the
 * seam I1, P1, T1 and L1 build their lines on, so a sale, a purchase and a
 * stock movement all name a product the same way.
 *
 * - A product with variants must be read with one of its variants; a product
 *   without must not name one.
 * - `unit` falls back to whole pieces (0 decimals) when the product has none.
 * - `unitCost` is `undefined` when nothing is recorded (never 0) — the
 *   ledger's moving average is the better figure once stock has moved.
 * - `taxGroup` is resolved product → category → the branch's default → the
 *   business's default; null sells tax-free.
 * - Read at a branch, `price` is that branch's own when it sets one, and
 *   `soldHere` says whether the branch sells it (lib/products/branch-catalog.ts).
 */

export interface SellableItemRequest {
  productId: string;
  variantId?: string | null;
}

export interface SellableUnit {
  _id: string | null;
  name: string;
  symbol: string;
  decimals: number;
}

export interface SellableItem {
  productId: string;
  variantId: string | null;
  /** "Shirt / Large" for a variant, the product's name otherwise. */
  name: string;
  productName: string;
  variantName?: string;
  kind: ProductKind;
  status: ProductStatus;
  sku?: string;
  barcode?: string;
  image?: string;
  unit: SellableUnit;
  price: number;
  comparePrice?: number;
  /**
   * Customer groups' own prices for this item (its variant's over the
   * every-variant ones): `customerPriceOf` (lib/customers/group-pricing.ts)
   * turns `price` into a customer's price with them. Empty: none.
   */
  groupPrices?: ItemGroupPrice[];
  /** Whether the branch read at sells it; true with no branch named. */
  soldHere: boolean;
  unitCost?: number;
  chargeTax: boolean;
  taxGroup: ResolvedTaxGroup | null;
  tracksStock: boolean;
  allowsOversell: boolean;
  reorderLevel?: number;
  defaultSupplierId: string | null;
}

/** Whole pieces: the unit of a product that names none. */
export const PIECE_UNIT: SellableUnit = { _id: null, name: "Piece", symbol: "pc", decimals: 0 };

/**
 * Reads many lines at once (one product query, one unit query, the tax tables
 * once). Throws NotFound for a missing product and a ValidationError for a
 * variant that is not the product's (or missing where the product has them).
 */
export async function readSellableItems(
  requests: SellableItemRequest[],
  options: { locationId?: string | null; tables?: TaxTables } = {},
): Promise<SellableItem[]> {
  if (requests.length === 0) return [];
  const ids = [...new Set(requests.map((request) => String(request.productId)))];
  if (ids.some((id) => !/^[a-f0-9]{24}$/i.test(id))) throw new NotFoundError("Product");
  const products = await loadProducts(ids.map((id) => id.toLowerCase()));
  const byId = new Map(products.map((product) => [String(product._id), product]));

  const unitIds = [...new Set(products.map((product) => product.unitId).filter(Boolean).map(String))];
  const units = unitIds.length
    ? await db
        .select({ _id: unitsTable._id, name: unitsTable.name, symbol: unitsTable.symbol, decimals: unitsTable.decimals })
        .from(unitsTable)
        .where(inArray(unitsTable._id, unitIds))
    : [];
  const unitById = new Map(units.map((unit) => [String(unit._id), unit]));
  const tables = options.tables ?? (await loadTaxTables());
  const groups = await resolveProductTaxGroups(products, { locationId: options.locationId, tables });

  return requests.map((request, index) => {
    const product = byId.get(String(request.productId));
    if (!product) throw new NotFoundError("Product");
    const variants = product.variants ?? [];
    const variant = request.variantId ? variants.find((entry) => String(entry._id) === String(request.variantId)) : undefined;
    if (request.variantId && !variant) {
      throw new ValidationError({ [`lines.${index}.variantId`]: ["Not a variant of this product"] });
    }
    if (!request.variantId && variants.length > 0) {
      throw new ValidationError({ [`lines.${index}.variantId`]: ["Choose a variant of this product"] });
    }
    const unit = product.unitId ? unitById.get(String(product.unitId)) : undefined;
    const here = branchPriceOf(product, variant ? String(variant._id) : null, options.locationId);
    return {
      productId: String(product._id),
      variantId: variant ? String(variant._id) : null,
      name: variant ? `${product.name} / ${variant.name}` : product.name,
      productName: product.name,
      ...(variant ? { variantName: variant.name } : {}),
      kind: product.kind ?? "stock",
      status: product.status,
      sku: variant?.sku ?? product.sku,
      barcode: variant?.barcode ?? product.barcode,
      image: variant?.image ?? product.images?.[0],
      unit: unit ? { _id: String(unit._id), name: unit.name, symbol: unit.symbol, decimals: unit.decimals } : PIECE_UNIT,
      price: here ? here.price : (variant?.price ?? product.price),
      comparePrice: here ? here.comparePrice : variant ? variant.comparePrice : product.comparePrice,
      groupPrices: itemGroupPrices(product, variant ? String(variant._id) : null),
      soldHere: isSoldAt(product, options.locationId),
      unitCost: resolveItemCost({ product, variant }),
      chargeTax: product.chargeTax !== false,
      taxGroup: groups.get(String(product._id)) ?? null,
      tracksStock: productTracksStock(product),
      allowsOversell: productAllowsOversell(product),
      reorderLevel: variant?.reorderLevel ?? product.reorderLevel,
      defaultSupplierId: product.defaultSupplierId ? String(product.defaultSupplierId) : null,
    };
  });
}
