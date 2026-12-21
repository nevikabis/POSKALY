import { convertQty, type UnitMeasure } from "@/lib/restaurant/till/unit-measures";

/**
 * CG-32 (D-465): a recipe's arithmetic, pure, so the server's depletion and costing and the recipe card's live
 * cost work one formula. A recipe line takes `qty` of its ingredient in its own unit for one round of the recipe,
 * which makes `yield` portions; `wastePercent` more is lost on the way (10 takes 1.1 times the amount). Selling
 * `sold` portions takes
 *
 *   sold × qty (in the ingredient's stock unit) ÷ yield × (1 + waste ÷ 100)
 *
 * of it. A portion costs what its ingredients take at their unit cost; an ingredient whose cost is not known
 * adds nothing and is counted, so a cost that leaves one out says so.
 */

/** The most lines a recipe (or a modifier option) holds. */
export const MAX_RECIPE_LINES = 50;
/** The most a line's waste share may be, in percent: six times the amount is then taken. */
export const MAX_RECIPE_WASTE_PERCENT = 500;
/** The most portions one round of a recipe makes. */
export const MAX_RECIPE_YIELD = 1_000_000;

/** One line as the arithmetic reads it. */
export interface RecipeLineMath {
  qty: number;
  wastePercent?: number | null;
  /** The unit `qty` is written in; null: the ingredient's own. */
  unit: UnitMeasure | null;
  /** The ingredient's stock unit; null: whole pieces. */
  stockUnit: UnitMeasure | null;
}

/**
 * What one portion takes of the line's ingredient, in its stock unit, waste included. Throws
 * `UnitConversionError` when the line's unit and the stock unit measure different things.
 */
export function portionQty(line: RecipeLineMath, yieldQty: number): number {
  const inStock = line.unit ? convertQty(line.qty, line.unit, line.stockUnit) : line.qty;
  const waste = 1 + Math.max(0, Number(line.wastePercent ?? 0)) / 100;
  const portions = yieldQty > 0 ? yieldQty : 1;
  return (inStock * waste) / portions;
}

/** What `sold` portions take of the line's ingredient, in its stock unit. */
export function soldQty(line: RecipeLineMath, yieldQty: number, sold: number): number {
  return portionQty(line, yieldQty) * sold;
}

/** A portion's cost from its ingredients' takes and unit costs; `missing` counts the ingredients without a cost. */
export function portionCost(takes: ReadonlyArray<{ qty: number; unitCost: number | null | undefined }>): { cost: number; missing: number } {
  let cost = 0;
  let missing = 0;
  for (const take of takes) {
    if (typeof take.unitCost === "number" && Number.isFinite(take.unitCost) && take.unitCost >= 0) cost += take.qty * take.unitCost;
    else missing += 1;
  }
  return { cost, missing };
}
