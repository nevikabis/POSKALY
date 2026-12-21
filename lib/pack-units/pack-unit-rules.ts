import { COUNT_MEASURE, MAX_UNIT_FACTOR, measureOf, measureOfSymbol, type UnitMeasure } from "@/lib/restaurant/till/unit-measures";

/**
 * Posmic CG-37 (D-490; packages/db/src/vocab/catalog/pack-units.ts): a product's pack units. Besides its stock unit (the
 * base: what stock is kept, counted and valued in), a product or one of its variants may be bought or sold in packs: a
 * carton of 24 pieces, a 25 kg sack of a product stocked in kilograms. A pack is a unit from the units list with a factor to
 * the base (`1 pack = factor × base`), its own barcode, an optional price (else the base price × factor) and flags: bought in
 * it, sold in it, the default for buying.
 *
 * A document line in a pack keeps the pack (its id, name, symbol), its factor then and the quantity in it, beside the line's
 * quantity and unit price or cost in the base unit (quantity = pack quantity × factor; per base unit = per pack ÷ factor):
 * every ledger, cache, match and report reads the base unit as before. Client-safe.
 *
 * Posify's units carry no dimension of their own: a unit's measure is its symbol's (`measureOfSymbol`: kg, g, L, ml, …; any
 * other symbol is counted).
 */

/** Pack units one product (all its variants together) may have. */
export const MAX_PACK_UNITS = 30;

/** The largest factor a pack takes (the units' own bound). */
export const MAX_PACK_FACTOR = MAX_UNIT_FACTOR;

/** A document line's pack, as it was when the line was written. */
export interface LinePack {
  /** The `product_units` row (no foreign key: the pack may later be removed; the line keeps its snapshot). */
  packUnitId: string;
  name: string;
  symbol: string;
  /** Base units in one pack, then. */
  factor: number;
  /** The quantity in the pack: the line's base quantity ÷ factor. */
  qty: number;
}

/** A pack an item is bought in, as a purchase form offers it. */
export interface BuyPack {
  id: string;
  name: string;
  symbol: string;
  decimals: number;
  factor: number;
  defaultBuy: boolean;
  barcode?: string;
}

/** Why a unit cannot be a pack of a product stocked in `base`, else null. */
export type PackFactorProblem = "dimension" | "measured" | "range" | "same_unit";

/** A unit's measure, from its symbol. */
export function unitMeasureOf(unit: { symbol?: string | null } | null | undefined): UnitMeasure {
  return unit?.symbol ? measureOfSymbol(unit.symbol) : COUNT_MEASURE;
}

/**
 * The factor a pack's unit fixes, when it does: a unit of the base's own dimension other than a count (a kilogram pack of a
 * product stocked in grams is 1000) is fixed by the two units' measures; a counted unit (a carton, a box, a dozen) holds as
 * many base units as the product says, so null.
 */
export function measuredPackFactor(pack: Partial<UnitMeasure> | null | undefined, base: Partial<UnitMeasure> | null | undefined): number | null {
  const packMeasure = measureOf(pack);
  const baseMeasure = measureOf(base ?? COUNT_MEASURE);
  if (packMeasure.dimension === "count" || packMeasure.dimension !== baseMeasure.dimension) return null;
  return Math.round((packMeasure.factor / baseMeasure.factor) * 1e6) / 1e6;
}

/**
 * The rule a pack's unit and factor follow: a counted unit (any base) with any positive factor, or a unit of the base's
 * dimension at the factor the two measures fix; a unit of another dimension never (grams of a thing counted in pieces mean
 * nothing). `sameUnit` is the pack naming the stock unit itself.
 */
export function packFactorProblem(
  pack: Partial<UnitMeasure> | null | undefined,
  base: Partial<UnitMeasure> | null | undefined,
  factor: number,
  sameUnit = false,
): PackFactorProblem | null {
  if (sameUnit) return "same_unit";
  if (!(Number.isFinite(factor) && factor > 0 && factor <= MAX_PACK_FACTOR) || Math.round(factor * 1e6) / 1e6 !== factor) return "range";
  const packMeasure = measureOf(pack);
  const baseMeasure = measureOf(base ?? COUNT_MEASURE);
  if (packMeasure.dimension === "count") return null;
  if (packMeasure.dimension !== baseMeasure.dimension) return "dimension";
  const measured = measuredPackFactor(packMeasure, baseMeasure);
  return measured !== null && Math.abs(measured - factor) > 1e-6 ? "measured" : null;
}

/** The message each problem is refused with. */
export const PACK_FACTOR_MESSAGES: Readonly<Record<PackFactorProblem, string>> = Object.freeze({
  dimension: "A pack is a counted unit, or a unit of what the stock unit measures",
  measured: "This unit's size is fixed by the stock unit: use the factor the two units give",
  range: "The factor must be more than 0, at most 1,000,000,000, with up to 6 decimals",
  same_unit: "The stock unit is not a pack of itself",
});

/** A line's name with its pack: "Water 500 ml (Carton)". */
export function packLineName(name: string, pack: { name: string } | null | undefined): string {
  return pack?.name ? `${name} (${pack.name})` : name;
}
