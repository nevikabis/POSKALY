/**
 * CG-32 (D-465): what a unit of measure measures, and how big it is. Every unit has a dimension (count,
 * mass or volume) and a factor to its dimension's base unit: a piece, a gram, a millilitre. 1 kg is
 * 1000 g, so the kilogram's factor is 1000; a litre's is 1000 (ml); a dozen's 12 (pieces). Two units of
 * one dimension convert into each other through their factors (core's `convertQty`); two of different
 * dimensions never do. Client-safe: the schema's CHECK, the units screen, the recipe card and the
 * server read it.
 *
 * Selling or buying in a pack of another size (a carton of 24 of one product) is a product's own pack,
 * CG-20's, not a unit's factor.
 */

export const UNIT_DIMENSIONS = ["count", "mass", "volume"] as const;
export type UnitDimension = (typeof UNIT_DIMENSIONS)[number];

/** A unit's measure: its dimension and how many of the dimension's base unit one of it is. */
export interface UnitMeasure {
  dimension: UnitDimension;
  /** More than 0, at most six decimals (the column is `numeric(20,6)`). */
  factor: number;
}

/** The base unit each dimension's factors count in. */
export const UNIT_DIMENSION_BASE: Readonly<Record<UnitDimension, string>> = { count: "pc", mass: "g", volume: "ml" };

/** A unit nobody said anything about: counted, one to one. */
export const COUNT_MEASURE: UnitMeasure = Object.freeze({ dimension: "count", factor: 1 });

/** The largest factor a unit takes (a tonne is 1,000,000 g). */
export const MAX_UNIT_FACTOR = 1_000_000_000;

/**
 * Units whose size is known by their symbol, in lower case: the migration that gave every unit a
 * measure (20261127080000_cg_recipes) filled existing units from this table, the installer gives new
 * ones theirs, and the units screen suggests it while a symbol is typed. Anything else is counted, one
 * to one, until someone says otherwise.
 */
export const KNOWN_UNIT_MEASURES: Readonly<Record<string, UnitMeasure>> = Object.freeze({
  mg: { dimension: "mass", factor: 0.001 },
  g: { dimension: "mass", factor: 1 },
  gm: { dimension: "mass", factor: 1 },
  kg: { dimension: "mass", factor: 1000 },
  lb: { dimension: "mass", factor: 453.59237 },
  lbs: { dimension: "mass", factor: 453.59237 },
  oz: { dimension: "mass", factor: 28.349523 },
  ml: { dimension: "volume", factor: 1 },
  cl: { dimension: "volume", factor: 10 },
  dl: { dimension: "volume", factor: 100 },
  l: { dimension: "volume", factor: 1000 },
  ltr: { dimension: "volume", factor: 1000 },
  "fl oz": { dimension: "volume", factor: 29.57353 },
  pc: { dimension: "count", factor: 1 },
  pcs: { dimension: "count", factor: 1 },
  dz: { dimension: "count", factor: 12 },
  doz: { dimension: "count", factor: 12 },
});

export function isUnitDimension(value: unknown): value is UnitDimension {
  return typeof value === "string" && (UNIT_DIMENSIONS as readonly string[]).includes(value);
}

/** The measure a symbol is known by (case aside), else a count of one. */
export function measureOfSymbol(symbol: string | null | undefined): UnitMeasure {
  const known = KNOWN_UNIT_MEASURES[String(symbol ?? "").trim().toLowerCase()];
  return known ? { ...known } : { ...COUNT_MEASURE };
}

/**
 * A quantity in one unit read in another (CG-32's one conversion helper): through their factors to their dimension's
 * base unit (a piece, a gram, a millilitre), 150 g is 0.15 kg and 2 dz is 24 pc. Two units of different dimensions
 * never convert (grams of a thing counted in pieces mean nothing): `UnitConversionError`. A unit not named (null) is
 * a product's whole pieces: a count of one. Pure: the server's depletion and costing and the recipe card read it.
 */
export class UnitConversionError extends Error {
  readonly code = "UNIT_DIMENSION_MISMATCH";

  constructor(
    readonly from: UnitDimension,
    readonly to: UnitDimension,
  ) {
    super(`A quantity in a unit of ${from} cannot be read in a unit of ${to}`);
    this.name = "UnitConversionError";
  }
}

/** A unit as its measure, or whole pieces when none (or a malformed one). */
export function measureOf(unit: Partial<UnitMeasure> | null | undefined): UnitMeasure {
  if (!unit || !isUnitDimension(unit.dimension) || !(typeof unit.factor === "number" && unit.factor > 0)) return COUNT_MEASURE;
  return { dimension: unit.dimension, factor: unit.factor };
}

/** Whether a quantity in `from` can be read in `to`: the same dimension. */
export function convertible(from: Partial<UnitMeasure> | null | undefined, to: Partial<UnitMeasure> | null | undefined): boolean {
  return measureOf(from).dimension === measureOf(to).dimension;
}

/**
 * `qty` in `from` as so much of `to`: qty × from's factor ÷ to's factor, unrounded (the stock ledger keeps six places
 * of what it moves). Throws `UnitConversionError` for units of different dimensions.
 */
export function convertQty(qty: number, from: Partial<UnitMeasure> | null | undefined, to: Partial<UnitMeasure> | null | undefined): number {
  const source = measureOf(from);
  const target = measureOf(to);
  if (source.dimension !== target.dimension) throw new UnitConversionError(source.dimension, target.dimension);
  if (source.factor === target.factor) return qty;
  return (qty * source.factor) / target.factor;
}
