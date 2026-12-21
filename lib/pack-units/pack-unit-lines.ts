import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productUnits, units } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { packBaseQty, packQtyOf, perBaseUnit } from "@/lib/till-core/pack-units";
import { ValidationError } from "@/lib/api/errors";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { isValidId } from "@/lib/ids";
import type { LinePack } from "./pack-unit-rules";

/**
 * Posmic CG-37 (D-490): a document line entered in a product's pack (a carton of 24), read and turned into the base unit.
 *
 * A purchase order, goods receipt, supplier bill or purchase return line, and a sale line, may name `packUnitId`: one
 * of the item's packs (its variant's own, else the product's of that unit), bought in it (purchasing) or sold in it
 * (selling). The line's quantity and its price or cost are then the pack's; the service turns them into the base unit
 * (quantity × factor, amount ÷ factor, six places) before its own rules run, and keeps the pack beside them
 * (`pack_*` columns). Stock, caches, the three-way match and the reports read the base unit as before.
 */

/** A pack as a line resolves it: what it holds and what it costs on its own. */
export interface ResolvedPack {
  packUnitId: string;
  unitId: string;
  name: string;
  symbol: string;
  /** Places a quantity in the pack may carry (its unit's). */
  decimals: number;
  factor: number;
  /** One pack's own price; null: the base price × factor. */
  price: number | null;
  buy: boolean;
  sell: boolean;
}

/** What the line does with the pack: bought in it, sold in it, or (an offline sale replayed) either, as long as it exists. */
export type PackUse = "buy" | "sell" | "buy_or_sell";

interface PackRequest {
  productId: string;
  variantId?: string | null;
  packUnitId?: string | null;
}

/**
 * The packs the lines name, in order (null for a line in the base unit). Refused, by the line's path (`lines.<n>.
 * packUnitId`): an id that is not a pack of the line's item (its variant's own, or the product's), or one not bought
 * (`buy`) or not sold (`sell`) in.
 */
export async function readLinePacks(lines: readonly PackRequest[], use: PackUse, executor: Executor = db, field = "lines"): Promise<Array<ResolvedPack | null>> {
  const named = lines.map((line) => (line.packUnitId ? String(line.packUnitId).trim().toLowerCase() : ""));
  const ids = [...new Set(named.filter(Boolean))];
  if (ids.length === 0) return lines.map(() => null);
  for (const [index, id] of named.entries()) if (id && !isValidId(id)) throw new ValidationError({ [`${field}.${index}.packUnitId`]: ["That pack was not found"] });
  const rows = await executor
    .select({
      _id: productUnits._id,
      productId: productUnits.productId,
      variantId: productUnits.variantId,
      unitId: productUnits.unitId,
      factor: productUnits.factor,
      price: productUnits.price,
      buy: productUnits.buy,
      sell: productUnits.sell,
      name: units.name,
      symbol: units.symbol,
      decimals: units.decimals,
    })
    .from(productUnits)
    .innerJoin(units, eq(units._id, productUnits.unitId))
    .where(inArray(productUnits._id, ids));
  const byId = new Map(rows.map((row) => [row._id, row]));
  return lines.map((line, index) => {
    const id = named[index]!;
    if (!id) return null;
    const at = `${field}.${index}.packUnitId`;
    const row = byId.get(id);
    const productId = String(line.productId ?? "").trim().toLowerCase();
    const variantId = line.variantId ? String(line.variantId).trim().toLowerCase() : null;
    if (!row || row.productId !== productId || (row.variantId !== null && row.variantId !== variantId)) {
      throw new ValidationError({ [at]: ["That pack is not one of this item's"] });
    }
    if (use === "buy" && !row.buy) throw new ValidationError({ [at]: [`${row.name} is not a pack this item is bought in`] });
    if (use === "sell" && !row.sell) throw new ValidationError({ [at]: [`${row.name} is not a pack this item is sold in`] });
    return {
      packUnitId: row._id,
      unitId: row.unitId,
      name: row.name,
      symbol: row.symbol,
      decimals: row.decimals,
      factor: Number(row.factor),
      price: row.price === null ? null : Number(row.price),
      buy: row.buy,
      sell: row.sell,
    };
  });
}

/**
 * A quantity in a pack as so many base units, checked: the pack's own places, and a base quantity at six places at
 * most that fits the base unit's (`baseDecimals`). Refused by `path`.
 */
export function packedQuantity(packQty: number, pack: ResolvedPack, baseDecimals: number, path: string, baseSymbol: string): number {
  if (!isValidQuantity(packQty, pack.decimals)) {
    throw new ValidationError({ [path]: [pack.decimals > 0 ? `A quantity in ${pack.symbol} takes up to ${pack.decimals} decimals` : `Enter whole ${pack.name}`] });
  }
  const base = packBaseQty(packQty, pack.factor);
  if (!isValidQuantity(base, baseDecimals)) {
    throw new ValidationError({ [path]: [`${packQty} ${pack.symbol} is ${base} ${baseSymbol}: the stock unit takes ${baseDecimals === 0 ? "whole units" : `up to ${baseDecimals} decimals`}`] });
  }
  return base;
}

/** An amount per pack (a price, a cost) per base unit, six places. */
export function perBase(amount: number, pack: Pick<ResolvedPack, "factor">): number {
  return perBaseUnit(amount, pack.factor);
}

/** The line's pack as stored: what was entered and its factor then. */
export function linePackOf(pack: ResolvedPack, packQty: number): LinePack {
  return { packUnitId: pack.packUnitId, name: pack.name, symbol: pack.symbol, factor: pack.factor, qty: packQty };
}

/** A line's pack as its `pack_*` columns (all null in the base unit). */
export function packColumnsOf(pack: LinePack | null | undefined) {
  return pack
    ? { packUnitId: pack.packUnitId, packName: pack.name.slice(0, 60), packSymbol: pack.symbol.slice(0, 20), packFactor: pack.factor, packQty: pack.qty }
    : { packUnitId: null, packName: null, packSymbol: null, packFactor: null, packQty: null };
}

/** A stored line's pack, back from its columns; null in the base unit. */
export function linePackFromRow(row: { packUnitId?: string | null; packName?: string | null; packSymbol?: string | null; packFactor?: number | string | null; packQty?: number | string | null }): LinePack | null {
  if (!row.packUnitId || row.packFactor === null || row.packFactor === undefined) return null;
  return { packUnitId: row.packUnitId, name: row.packName ?? "", symbol: row.packSymbol ?? "", factor: Number(row.packFactor), qty: Number(row.packQty ?? 0) };
}

/** A base quantity of a line read in its pack (for a part of it: a receipt's remainder, a return). */
export function inPack(baseQty: number, pack: Pick<LinePack, "factor"> | null | undefined): number {
  return pack ? packQtyOf(baseQty, pack.factor) : baseQty;
}

/** The pack a purchase line starts in, per item: the default buying pack (its variant's own over the product's). */
export async function defaultBuyPacks(items: ReadonlyArray<{ productId: string; variantId: string | null }>, executor: Executor = db): Promise<Map<string, ResolvedPack>> {
  const productIds = [...new Set(items.map((item) => item.productId))].filter(isValidId);
  if (productIds.length === 0) return new Map();
  const rows = await executor
    .select({
      _id: productUnits._id,
      productId: productUnits.productId,
      variantId: productUnits.variantId,
      unitId: productUnits.unitId,
      factor: productUnits.factor,
      price: productUnits.price,
      buy: productUnits.buy,
      sell: productUnits.sell,
      name: units.name,
      symbol: units.symbol,
      decimals: units.decimals,
    })
    .from(productUnits)
    .innerJoin(units, eq(units._id, productUnits.unitId))
    .where(and(inArray(productUnits.productId, productIds), eq(productUnits.defaultBuy, true)));
  const found = new Map<string, ResolvedPack>();
  for (const item of items) {
    const own = rows.find((row) => row.productId === item.productId && row.variantId !== null && row.variantId === item.variantId);
    const shared = rows.find((row) => row.productId === item.productId && row.variantId === null);
    const row = own ?? shared;
    if (!row) continue;
    found.set(`${item.productId}:${item.variantId ?? ""}`, {
      packUnitId: row._id,
      unitId: row.unitId,
      name: row.name,
      symbol: row.symbol,
      decimals: row.decimals,
      factor: Number(row.factor),
      price: row.price === null ? null : Number(row.price),
      buy: row.buy,
      sell: row.sell,
    });
  }
  return found;
}

/**
 * A sale's packs, by cart line (createSale): only a stock item's line is sold in a pack (no combo, gift card, service
 * or custom line). A live sale needs the pack to be sold in; an offline sale already happened, so a pack since taken
 * off the tills stands while it exists (one removed is refused: its factor is gone).
 */
export async function salePacksOf(
  lines: ReadonlyArray<{ productId?: unknown; variantId?: unknown; packUnitId?: unknown }>,
  items: ReadonlyArray<{ kind: string; productId: string; variantId: string | null; name: string }>,
  options: { offlineReplay: boolean },
  executor: Executor = db,
): Promise<Array<ResolvedPack | null>> {
  const asked = lines.map((line) => (line.packUnitId ? String(line.packUnitId) : null));
  if (asked.every((id) => !id)) return lines.map(() => null);
  asked.forEach((id, index) => {
    if (id && items[index]?.kind !== "stock") throw new ValidationError({ [`lines.${index}.packUnitId`]: [`${items[index]?.name ?? "This item"} is not sold in packs`] });
  });
  const requests = lines.map((_, index) => ({ productId: items[index]!.productId, variantId: items[index]!.variantId, packUnitId: asked[index] }));
  if (!options.offlineReplay) return readLinePacks(requests, "sell", executor);
  return readLinePacks(requests, "buy_or_sell", executor);
}

/**
 * A purchasing line entered in a pack, as its service's own rules read it: the quantity in base units (checked: the
 * pack's places, and the base unit's) and the per-pack amount (`costKey`: a cost or a price, when given) per base
 * unit, unrounded (the service rounds it as it always has); the pack as the line keeps it. A line in the base unit
 * comes back as it was.
 */
export function basePurchaseLine<L extends { quantity: number }>(
  line: L,
  pack: ResolvedPack | null | undefined,
  unit: { decimals: number; symbol: string },
  path: string,
  costKey?: keyof L,
): { line: L; pack: LinePack | null } {
  if (!pack) return { line, pack: null };
  const quantity = packedQuantity(line.quantity, pack, unit.decimals, `${path}.quantity`, unit.symbol);
  const next = { ...line, quantity };
  if (costKey !== undefined && typeof line[costKey] === "number") (next as Record<string, unknown>)[costKey as string] = (line[costKey] as number) / pack.factor;
  return { line: next, pack: linePackOf(pack, line.quantity) };
}

/**
 * BT Wholesale QA (D-804): document lines entered in packs as the base unit (qty × factor, a typed price ÷ factor, no pack),
 * for rules that read the base unit (a customer's minimum order). `packs` in the lines' order (readLinePacks).
 */
export function baseLinesOf<T extends { qty: number; price?: number | null; packUnitId?: string | null }>(lines: readonly T[], packs: ReadonlyArray<ResolvedPack | null>): T[] {
  return lines.map((line, index) => {
    const pack = packs[index] ?? null;
    if (!pack) return line;
    return { ...line, packUnitId: null, qty: packBaseQty(line.qty, pack.factor), ...(line.price === undefined || line.price === null ? {} : { price: perBaseUnit(line.price, pack.factor) }) };
  });
}
