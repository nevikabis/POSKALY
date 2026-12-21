import { MAX_RECIPE_LINES, MAX_RECIPE_WASTE_PERCENT, MAX_RECIPE_YIELD, portionCost, portionQty } from "@/lib/recipes/recipe-rules";
import { convertible, measureOfSymbol, UnitConversionError, type UnitDimension } from "@/lib/restaurant/till/unit-measures";
import type { RecipeUnit } from "@/lib/recipes/recipe-catalog";
import type { IngredientChoice, IngredientLineView, ProductRecipesView, RecipeView } from "@/lib/recipes/recipe-store";

/**
 * CG-32 (D-465): the Recipe card's model, as the API answers a product's recipes (`recipes.get`): the drafts the
 * card edits, the units a line may be written in (its ingredient's stock unit's dimension), a portion's live cost
 * by the server's own formula (packages/db's recipe-rules, through core's client-safe unit-rules), and the body a
 * save sends. Client-safe and pure.
 */

// rst-t2: posify's own types (lib/recipes/recipe-store.ts), as /api/restaurant/recipes answers them.
export type ProductRecipes = ProductRecipesView;
export type Recipe = RecipeView;
export type RecipeIngredientLine = IngredientLineView;
export type { RecipeUnit };
export type RecipeIngredientChoice = IngredientChoice;

/** rst-t2: posify's units carry no measure; a unit's is read off its symbol (kg, g, l, ml, dz…). */
export function unitViewsOf(units: ReadonlyArray<{ _id: string; name: string; symbol: string; decimals: number }>): UnitView[] {
  return units.map((unit) => ({ ...unit, ...measureOfSymbol(unit.symbol) }));
}

/** A unit the card converts by. */
export interface UnitView {
  _id: string | null;
  name: string;
  symbol: string;
  decimals: number;
  dimension: UnitDimension;
  factor: number;
}

/** A line as the card edits it: its inputs as typed. */
export interface LineDraft {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  stockUnit: UnitView;
  /** Null: the stock unit. */
  unitId: string | null;
  qty: string;
  wastePercent: string;
  /** A stock unit's cost now (cost viewers only); null: unknown. */
  unitCost: number | null;
  problem?: RecipeIngredientLine["problem"];
}

export interface RecipeDraft {
  key: string;
  /** Null: the product's own recipe. */
  variantId: string | null;
  yieldQty: string;
  lines: LineDraft[];
}

let sequence = 0;
const nextKey = () => `draft-${(sequence += 1)}`;

/** A wire unit (its factor a decimal string) as the card's. */
export function unitViewOf(unit: RecipeUnit): UnitView {
  return { _id: unit._id, name: unit.name, symbol: unit.symbol, decimals: unit.decimals, dimension: unit.dimension, factor: Number(unit.factor) || 1 };
}

const numberOr = (value: string | number | null | undefined, fallback: number | null = null): number | null => {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** The API's recipes as drafts. */
export function draftsOf(view: ProductRecipes): RecipeDraft[] {
  return view.recipes.map((recipe) => ({
    key: nextKey(),
    variantId: recipe.variantId,
    yieldQty: String(recipe.yieldQty),
    lines: recipe.lines.map((line) => ({
      key: nextKey(),
      productId: line.productId,
      variantId: line.variantId,
      name: line.name,
      sku: line.sku,
      stockUnit: unitViewOf(line.stockUnit),
      unitId: line.unitId,
      qty: String(line.qty),
      wastePercent: String(line.wastePercent ?? "0") === "0" ? "" : String(line.wastePercent),
      unitCost: numberOr(line.unitCost ?? null),
      ...(line.problem ? { problem: line.problem } : {}),
    })),
  }));
}

/** An empty recipe, for the product (variant null) or one variant. */
export function emptyRecipe(variantId: string | null): RecipeDraft {
  return { key: nextKey(), variantId, yieldQty: "1", lines: [] };
}

/** A picked ingredient as a new line, written in its stock unit. */
export function lineOfChoice(choice: RecipeIngredientChoice): LineDraft {
  return {
    key: nextKey(),
    productId: choice.productId,
    variantId: choice.variantId,
    name: choice.name,
    sku: choice.sku,
    stockUnit: unitViewOf(choice.unit),
    unitId: choice.unit._id,
    qty: "",
    wastePercent: "",
    unitCost: numberOr(choice.unitCost ?? null),
  };
}

/** The units a line may be written in: those of its stock unit's dimension, the stock unit first. */
export function unitChoices(stockUnit: UnitView, units: readonly UnitView[]): UnitView[] {
  const same = units.filter((unit) => unit._id !== stockUnit._id && convertible(unit, stockUnit));
  return [stockUnit, ...same.sort((a, b) => a.factor - b.factor)];
}

/** What one portion takes of a line's ingredient, in its stock unit; null while the line is not a number yet. */
export function linePortion(line: LineDraft, yieldQty: string, units: readonly UnitView[]): number | null {
  const qty = numberOr(line.qty);
  const portions = numberOr(yieldQty);
  if (qty === null || qty <= 0 || portions === null || portions <= 0) return null;
  const unit = line.unitId === null || line.unitId === line.stockUnit._id ? null : (units.find((each) => each._id === line.unitId) ?? null);
  try {
    return portionQty({ qty, wastePercent: numberOr(line.wastePercent, 0), unit, stockUnit: line.stockUnit }, portions);
  } catch (error) {
    if (error instanceof UnitConversionError) return null;
    throw error;
  }
}

/** A portion's live cost: each line's take at its unit's cost now; `missing` lines have none known. */
export function draftCost(recipe: RecipeDraft, units: readonly UnitView[]): { perPortion: number; missing: number } {
  const { cost, missing } = portionCost(recipe.lines.map((line) => ({ qty: linePortion(line, recipe.yieldQty, units) ?? 0, unitCost: line.unitCost })));
  return { perPortion: cost, missing };
}

/** What is wrong with the drafts before a save, as message keys (the server says it again, in English). */
export function draftProblems(recipes: readonly RecipeDraft[]): string[] {
  const problems = new Set<string>();
  for (const recipe of recipes) {
    const portions = numberOr(recipe.yieldQty);
    if (portions === null || portions <= 0 || portions > MAX_RECIPE_YIELD) problems.add("yield");
    if (recipe.lines.length === 0) problems.add("noLines");
    if (recipe.lines.length > MAX_RECIPE_LINES) problems.add("tooManyLines");
    for (const line of recipe.lines) {
      const qty = numberOr(line.qty);
      if (qty === null || qty <= 0) problems.add("qty");
      const waste = numberOr(line.wastePercent, 0);
      if (waste === null || waste < 0 || waste > MAX_RECIPE_WASTE_PERCENT) problems.add("waste");
    }
  }
  return [...problems];
}

/** The body `recipes.set` takes. */
export function bodyOf(recipes: readonly RecipeDraft[], version: number) {
  return {
    version,
    recipes: recipes.map((recipe) => ({
      variantId: recipe.variantId,
      yieldQty: Number(recipe.yieldQty.trim() || "1"),
      lines: recipe.lines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        qty: Number(line.qty.trim()),
        unitId: line.unitId,
        wastePercent: Number(line.wastePercent.trim() || "0"),
      })),
    })),
  };
}
