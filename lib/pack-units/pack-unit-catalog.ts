import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productUnits, units } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { BuyPack } from "./pack-unit-rules";
import type { POSPack, POSProduct } from "@/lib/pos/pos-types";

/**
 * Posmic CG-37 (D-490): the packs the tills sell in, on the products they list (the till's grid, its offline snapshot and
 * delta, a scan's answer). Only packs sold in (`sell`): a product without variants carries its own; each variant
 * carries its own packs, then the product's of the units it has none of. Prices are the packs' own (none: the till
 * works out the item's price × factor, as the server does).
 */

interface SellPackRow {
  _id: string;
  productId: string;
  variantId: string | null;
  position: number;
  unitId: string;
  factor: number;
  barcode: string | null;
  price: number | null;
  name: string;
  symbol: string;
  decimals: number;
}

async function sellPackRows(productIds: readonly string[], executor: Executor): Promise<SellPackRow[]> {
  if (productIds.length === 0) return [];
  const rows = await executor
    .select({
      _id: productUnits._id,
      productId: productUnits.productId,
      variantId: productUnits.variantId,
      position: productUnits.position,
      unitId: productUnits.unitId,
      factor: productUnits.factor,
      barcode: productUnits.barcode,
      price: productUnits.price,
      name: units.name,
      symbol: units.symbol,
      decimals: units.decimals,
    })
    .from(productUnits)
    .innerJoin(units, eq(units._id, productUnits.unitId))
    .where(and(inArray(productUnits.productId, [...new Set(productIds)]), eq(productUnits.sell, true)));
  return rows
    .map((row) => ({ ...row, factor: Number(row.factor), price: row.price === null ? null : Number(row.price) }))
    .sort((a, b) => a.position - b.position);
}

function posPack(row: SellPackRow): POSPack {
  return {
    id: row._id,
    unitId: row.unitId,
    name: row.name,
    symbol: row.symbol,
    decimals: row.decimals,
    factor: row.factor,
    ...(row.barcode ? { barcode: row.barcode } : {}),
    ...(row.price !== null ? { price: row.price } : {}),
  };
}

/** A variant's packs: its own, then the product's of the units it has none of. */
export function packsForItem(rows: readonly SellPackRow[], productId: string, variantId: string | null): POSPack[] {
  const mine = rows.filter((row) => row.productId === productId);
  if (variantId === null) return mine.filter((row) => row.variantId === null).map(posPack);
  const own = mine.filter((row) => row.variantId === variantId);
  const ownUnits = new Set(own.map((row) => row.unitId));
  return [...own, ...mine.filter((row) => row.variantId === null && !ownUnits.has(row.unitId))].map(posPack);
}

/** The products with their packs: a product without variants on itself, a product with them on each variant. */
export async function withPackUnits<T extends POSProduct>(products: T[], executor: Executor = db): Promise<T[]> {
  const candidates = products.filter((product) => product.kind === "stock");
  if (candidates.length === 0) return products;
  const rows = await sellPackRows(
    candidates.map((product) => product._id),
    executor,
  );
  if (rows.length === 0) return products;
  return products.map((product) => {
    if (product.kind !== "stock" || !rows.some((row) => row.productId === product._id)) return product;
    if (product.variants.length === 0) {
      const packs = packsForItem(rows, product._id, null);
      return packs.length ? { ...product, packs } : product;
    }
    return {
      ...product,
      variants: product.variants.map((variant) => {
        const packs = packsForItem(rows, product._id, variant._id);
        return packs.length ? { ...variant, packs } : variant;
      }),
    };
  });
}

export type { BuyPack } from "./pack-unit-rules";

/**
 * The packs each item is bought in, by `productId|variantId`: a variant's own, then the product's of the units it has
 * none of; the default buying pack first.
 */
export async function buyPacksOf(items: ReadonlyArray<{ productId: string; variantId: string | null }>, executor: Executor = db): Promise<Map<string, BuyPack[]>> {
  const productIds = [...new Set(items.map((item) => item.productId))];
  if (productIds.length === 0) return new Map();
  const rows = await executor
    .select({
      _id: productUnits._id,
      productId: productUnits.productId,
      variantId: productUnits.variantId,
      position: productUnits.position,
      unitId: productUnits.unitId,
      factor: productUnits.factor,
      barcode: productUnits.barcode,
      defaultBuy: productUnits.defaultBuy,
      name: units.name,
      symbol: units.symbol,
      decimals: units.decimals,
    })
    .from(productUnits)
    .innerJoin(units, eq(units._id, productUnits.unitId))
    .where(and(inArray(productUnits.productId, productIds), eq(productUnits.buy, true)));
  const sorted = rows.sort((a, b) => a.position - b.position);
  const found = new Map<string, BuyPack[]>();
  for (const item of items) {
    const mine = sorted.filter((row) => row.productId === item.productId);
    const own = item.variantId ? mine.filter((row) => row.variantId === item.variantId) : mine.filter((row) => row.variantId === null);
    const ownUnits = new Set(own.map((row) => row.unitId));
    const shared = item.variantId ? mine.filter((row) => row.variantId === null && !ownUnits.has(row.unitId)) : [];
    const packs = [...own, ...shared]
      .map((row) => ({
        id: row._id,
        name: row.name,
        symbol: row.symbol,
        decimals: row.decimals,
        factor: Number(row.factor),
        defaultBuy: row.defaultBuy,
        ...(row.barcode ? { barcode: row.barcode } : {}),
      }))
      .sort((a, b) => Number(b.defaultBuy) - Number(a.defaultBuy));
    if (packs.length) found.set(`${item.productId}|${item.variantId ?? ""}`, packs);
  }
  return found;
}
