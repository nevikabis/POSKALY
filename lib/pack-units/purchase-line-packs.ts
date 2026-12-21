import type { BuyPack } from "./pack-unit-rules";

/**
 * Posmic CG-37 (D-490): a purchase form's line in a pack (a carton of 24): the unit it is entered in, the packs it may be,
 * and its cost per the chosen unit. The server keeps the base unit (quantity × factor, cost ÷ factor). Client-safe.
 */

export interface PackedPurchaseLine {
  /** The item's own (stock) unit. */
  baseUnit: { name: string; symbol: string; decimals: number };
  /** The packs the item is bought in; empty: none. */
  packs: readonly BuyPack[];
  /** The pack the line is in; null: the item's own unit. */
  packUnitId: string | null;
  /** The unit the line's quantity and cost are in now. */
  unit: { symbol: string; decimals: number };
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** The pack a line is in, if any. */
export function packOfLine(line: Pick<PackedPurchaseLine, "packs" | "packUnitId">): BuyPack | null {
  return line.packUnitId ? (line.packs.find((pack) => pack.id === line.packUnitId) ?? null) : null;
}

/** Where a new line of a picked item starts: the pack its barcode named, else its default buying pack, else its own unit. */
export function startingPack(item: { packs?: readonly BuyPack[]; scannedPackId?: string }): BuyPack | null {
  const packs = item.packs ?? [];
  return packs.find((pack) => pack.id === item.scannedPackId) ?? packs.find((pack) => pack.defaultBuy) ?? null;
}

/** A per-unit amount (a cost, a price) read in another unit: through the base unit. */
export function amountInPack(amount: number, from: Pick<BuyPack, "factor"> | null, to: Pick<BuyPack, "factor"> | null): number {
  const perBase = from ? amount / from.factor : amount;
  return round6(to ? perBase * to.factor : perBase);
}

/** The line in another unit: the same quantity number, its per-unit amount (`amountKey`) read in the new unit. */
export function switchLinePack<L extends PackedPurchaseLine>(line: L, packUnitId: string | null, amountKey?: keyof L): L {
  const from = packOfLine(line);
  const to = packUnitId ? (line.packs.find((pack) => pack.id === packUnitId) ?? null) : null;
  if ((from?.id ?? null) === (to?.id ?? null)) return line;
  const next: L = { ...line, packUnitId: to?.id ?? null, unit: to ? { symbol: to.symbol, decimals: to.decimals } : { symbol: line.baseUnit.symbol, decimals: line.baseUnit.decimals } };
  if (amountKey !== undefined && typeof line[amountKey] === "number") (next as Record<string, unknown>)[amountKey as string] = amountInPack(line[amountKey] as number, from, to);
  return next;
}

/** A base quantity read in the line's pack (a remainder to receive, to bill, to return). */
export function quantityInPack(baseQty: number, pack: Pick<BuyPack, "factor"> | null): number {
  return pack ? round6(baseQty / pack.factor) : baseQty;
}
