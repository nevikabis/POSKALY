import { soldQty } from "@/lib/recipes/recipe-rules";
import { UnitConversionError } from "@/lib/restaurant/till/unit-measures";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { recipeItemKey, type IngredientItem, type RecipeUnit } from "./recipe-catalog";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ row 9, §৩ C-এর 5): a recipe scaled by portions, pure.
 * The one formula a sale's depletion (recipe-depletion.ts `planIngredientTakes`) and a catering production plan both use:
 * each line takes
 *
 *   portions × qty (in the ingredient's stock unit) ÷ the recipe's yield × (1 + waste)
 *
 * (recipe-rules.ts `soldQty`), a line's takes of one ingredient are summed and rounded to six places, and a total that
 * rounds to nothing is left out. An ingredient that holds no stock (Track stock off, another kind) is left out quietly;
 * one whose variant the line names no longer exists, or whose unit no longer converts, is left out and named in
 * `problems` (the caller's Activity log or the plan's warnings). Nothing here reads the database: the caller reads the
 * recipe, its ingredients (`readIngredientItems`) and their units (`readRecipeUnits`) first.
 */

/** One recipe line as the scaler reads it, with the yield of the recipe it belongs to (1 for an option's line). */
export interface ScaleRecipeLine {
  productId: string;
  variantId: string | null;
  qty: number;
  unitId: string | null;
  wastePercent: number;
  yieldQty: number;
}

/** So much of one ingredient, in its stock unit, that the portions take. */
export interface ScaledIngredient {
  productId: string;
  variantId: string | null;
  /** Positive, six places. */
  qty: number;
  name: string;
  unitSymbol: string;
}

export interface ScaleRecipeInput {
  lines: readonly ScaleRecipeLine[];
  /** How many portions (a sale line's quantity; a catering dish's guests × portion per guest). */
  portions: number;
  /** The ingredients, by `recipeItemKey`. */
  items: ReadonlyMap<string, IngredientItem>;
  /** The lines' units, by id. */
  units: ReadonlyMap<string, RecipeUnit>;
  /** Where a left-out ingredient is named; omitted: not named. */
  problems?: Set<string>;
}

/** What `portions` of the recipe take of each ingredient, one entry per ingredient, in the order first met. */
export function scaleRecipe(input: ScaleRecipeInput): ScaledIngredient[] {
  const merged = new Map<string, ScaledIngredient>();
  if (!(input.portions > 0)) return [];
  for (const line of input.lines) {
    const item = input.items.get(recipeItemKey(line));
    if (!item) continue;
    // Nothing to take from a shelf the item does not keep; a line naming a variant it no longer has is left out.
    if (!item.holdsStock) continue;
    if (!item.shapeKnown) {
      input.problems?.add(`${item.name}: the recipe names a variant it no longer has`);
      continue;
    }
    let qty: number;
    try {
      const unit = line.unitId ? (input.units.get(line.unitId) ?? null) : null;
      qty = soldQty({ qty: line.qty, wastePercent: line.wastePercent, unit, stockUnit: item.unit }, line.yieldQty, input.portions);
    } catch (error) {
      if (error instanceof UnitConversionError) {
        input.problems?.add(`${item.name}: the recipe's unit no longer converts to ${item.unit.symbol}`);
        continue;
      }
      throw error;
    }
    const key = recipeItemKey(line);
    const before = merged.get(key);
    merged.set(key, { productId: item.productId, variantId: item.variantId, qty: (before?.qty ?? 0) + qty, name: item.name, unitSymbol: item.unit.symbol });
  }
  return [...merged.values()].map((entry) => ({ ...entry, qty: roundQuantity(entry.qty) })).filter((entry) => entry.qty > 0);
}

/** Two scaled lists summed by ingredient (a day's dishes into one list), six places. */
export function sumScaled(lists: ReadonlyArray<readonly ScaledIngredient[]>): ScaledIngredient[] {
  const merged = new Map<string, ScaledIngredient>();
  for (const list of lists) {
    for (const entry of list) {
      const key = recipeItemKey(entry);
      const before = merged.get(key);
      merged.set(key, { ...entry, qty: roundQuantity((before?.qty ?? 0) + entry.qty) });
    }
  }
  return [...merged.values()];
}
