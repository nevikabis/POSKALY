import { and, asc, eq, inArray, max, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productRecipeLines, productRecipes, products, productVariants, rstModifierGroups, rstModifierOptionIngredients, rstModifierOptions } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { MAX_RECIPE_LINES, MAX_RECIPE_WASTE_PERCENT, MAX_RECIPE_YIELD, portionCost, portionQty } from "@/lib/recipes/recipe-rules";
import { convertible, UnitConversionError } from "@/lib/restaurant/till/unit-measures";
import type { ProductKind } from "@/lib/products/product-kinds";
import { containsText } from "@/lib/access/pg-helpers";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { changedSinceReadError } from "@/lib/catalog/edit-version";
import { isValidId } from "@/lib/ids";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { currentUnitCosts, readIngredientItems, readRecipeUnits, recipeItemKey, type IngredientItem, type RecipeUnit } from "./recipe-catalog";
import { MADE_KINDS } from "./recipe-depletion";
import { RECIPE_AUDIT_RESOURCE } from "./recipe-values";

/**
 * CG-32 (D-465): a product's recipes and a modifier option's ingredients, read and written whole.
 *
 * - A made item is a product of kind `stock` (with Track stock off) or `service`, with a recipe for the product
 *   (every variant without one of its own follows it) and, if it likes, one per variant. It holds no stock of its
 *   own: a recipe is refused on a product that keeps stock (Track stock on), and the product service refuses
 *   switching Track stock on while it has one (`assertMadeItemHoldsNoStock`).
 * - An ingredient is a stock product (Track stock on, not archived), or one of its variants; a line names it once,
 *   in a unit of its stock unit's dimension (or its own unit), with an optional waste share.
 * - A save replaces the product's recipes, pinned to the version read (the latest write's time); the Activity log
 *   records it under the product. Reads and writes are the business's own rows (RLS).
 *
 * Costs (a unit's average now, a portion's cost) are read only for a viewer who may see cost.
 */

export interface RecipeActor {
  audit: AuditContext;
  canViewCost: boolean;
}

/** One ingredient line as the editor shows it (a recipe's, or an option's). */
export interface IngredientLineView {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  /** The ingredient's stock unit: what its shelves count. */
  stockUnit: RecipeUnit;
  /** The unit `qty` is written in; null: the stock unit. */
  unitId: string | null;
  unit: RecipeUnit | null;
  qty: number;
  wastePercent: number;
  /** What one portion takes, in the stock unit, waste included; null when the line's unit no longer converts. */
  portionQty: number | null;
  /** A unit of the ingredient's cost now (cost viewers only); null when none is known. */
  unitCost?: number | null;
  /** What this line adds to a portion's cost (cost viewers only); null when unknown. */
  portionCost?: number | null;
  /** Why a sale would leave this line out now: no longer a stock item, archived, a variant gone, a unit that does not convert. */
  problem?: "not_stocked" | "archived" | "variant" | "unit";
}

export interface RecipeView {
  id: string;
  /** Null: the product's own recipe, which every variant without one follows. */
  variantId: string | null;
  yieldQty: number;
  lines: IngredientLineView[];
  /** A portion's cost at the ingredients' cost now (cost viewers only): `missing` lines have no cost known. */
  cost?: { perPortion: number; missing: number };
}

export interface ProductRecipesView {
  productId: string;
  name: string;
  kind: ProductKind;
  /** It keeps stock of its own (a stock product with Track stock on): a recipe cannot be saved on it. */
  holdsStock: boolean;
  variants: Array<{ id: string; name: string }>;
  recipes: RecipeView[];
  /** The version a save names: the latest write's time in ms, 0 when it has none. */
  version: number;
}

export interface IngredientLineInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  unitId?: string | null;
  wastePercent?: number | null;
}

export interface RecipeInput {
  variantId?: string | null;
  yieldQty?: number | null;
  lines: IngredientLineInput[];
}

export interface SaveRecipesInput {
  recipes: RecipeInput[];
  /** The version read (`ProductRecipesView.version`); a write since answers 412. */
  version?: number | null;
}

const PLACES = 1e6;

function decimalsWithin(value: number, places: number): boolean {
  const scaled = value * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function idOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value).trim().toLowerCase();
  return isValidId(id) ? id : "invalid";
}

// ---------------------------------------------------------------------------
// Lines: checked, and drawn for the editor
// ---------------------------------------------------------------------------

interface CheckedLine {
  productId: string;
  variantId: string | null;
  qty: number;
  unitId: string | null;
  wastePercent: number;
}

/**
 * A list of ingredient lines as a save writes them: each ingredient a stock item (Track stock on, not archived),
 * named by its variant when it has them, once; a quantity above 0 with six places at most; a unit of its stock
 * unit's dimension; a waste share from 0 to 500 % with four places at most. `madeId` is refused as its own ingredient.
 */
async function checkLines(input: readonly IngredientLineInput[], field: string, madeId: string | null, executor: Executor): Promise<CheckedLine[]> {
  if (!Array.isArray(input) || input.length === 0) problem(field, "Add at least one ingredient");
  if (input.length > MAX_RECIPE_LINES) problem(field, `At most ${MAX_RECIPE_LINES} ingredients`);
  const asked = input.map((line, index) => {
    const at = `${field}.${index}`;
    const productId = idOrNull(line?.productId);
    if (!productId || productId === "invalid") problem(`${at}.productId`, "Choose the ingredient");
    const variantId = idOrNull(line.variantId);
    if (variantId === "invalid") problem(`${at}.variantId`, "Choose the ingredient's variant");
    const unitId = idOrNull(line.unitId);
    if (unitId === "invalid") problem(`${at}.unitId`, "Choose a unit");
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_RECIPE_YIELD * 1000 || !decimalsWithin(qty, 6)) problem(`${at}.qty`, "Enter how much: more than 0, with at most 6 decimals");
    const wastePercent = line.wastePercent === null || line.wastePercent === undefined ? 0 : Number(line.wastePercent);
    if (!Number.isFinite(wastePercent) || wastePercent < 0 || wastePercent > MAX_RECIPE_WASTE_PERCENT || !decimalsWithin(wastePercent, 4)) {
      problem(`${at}.wastePercent`, `The waste is 0 to ${MAX_RECIPE_WASTE_PERCENT} percent`);
    }
    return { productId, variantId, unitId, qty: Math.round(qty * PLACES) / PLACES, wastePercent };
  });
  const items = await readIngredientItems(asked, executor);
  const unitsById = await readRecipeUnits(asked.map((line) => line.unitId), executor);
  const seen = new Set<string>();
  asked.forEach((line, index) => {
    const at = `${field}.${index}`;
    const item = items.get(recipeItemKey(line));
    if (!item) problem(`${at}.productId`, "That product no longer exists");
    if (line.productId === madeId) problem(`${at}.productId`, "An item is not its own ingredient");
    if (!item.holdsStock) problem(`${at}.productId`, `${item.name} keeps no stock: an ingredient is a stock item with Track stock on`);
    if (item.status === "archived") problem(`${at}.productId`, `${item.name} is archived`);
    if (!item.shapeKnown) problem(`${at}.variantId`, line.variantId ? `Not a variant of ${item.name}` : `Choose which variant of ${item.name}`);
    if (line.unitId) {
      const unit = unitsById.get(line.unitId);
      if (!unit) problem(`${at}.unitId`, "That unit no longer exists");
      if (!convertible(unit, item.unit)) problem(`${at}.unitId`, `${item.name} is counted in ${item.unit.symbol}: choose a unit that converts to it`);
    }
    const key = recipeItemKey(line);
    if (seen.has(key)) problem(`${at}.productId`, `${item.name} is listed twice: give it once, with the whole amount`);
    seen.add(key);
  });
  return asked;
}

interface StoredLine {
  _id: string;
  productId: string;
  variantId: string | null;
  qty: number;
  unitId: string | null;
  wastePercent: number;
}

/** Stored lines as the editor draws them, each with what one portion takes and, for a cost viewer, what it costs. */
async function lineViews(
  lines: readonly StoredLine[],
  yieldQty: number,
  options: { canViewCost: boolean; costs?: ReadonlyMap<string, number | null>; items: ReadonlyMap<string, IngredientItem>; units: ReadonlyMap<string, RecipeUnit> },
): Promise<{ lines: IngredientLineView[]; cost?: { perPortion: number; missing: number } }> {
  const views: IngredientLineView[] = [];
  const takes: Array<{ qty: number; unitCost: number | null }> = [];
  for (const line of lines) {
    const item = options.items.get(recipeItemKey(line));
    const unit = line.unitId ? (options.units.get(line.unitId) ?? null) : null;
    const stockUnit = item?.unit ?? unit ?? { _id: null, name: "Piece", symbol: "pc", decimals: 0, dimension: "count" as const, factor: 1 };
    let perPortion: number | null;
    try {
      perPortion = roundQuantity(portionQty({ qty: line.qty, wastePercent: line.wastePercent, unit, stockUnit }, yieldQty));
    } catch (error) {
      if (!(error instanceof UnitConversionError)) throw error;
      perPortion = null;
    }
    const issue: IngredientLineView["problem"] = !item || !item.holdsStock ? "not_stocked" : item.status === "archived" ? "archived" : !item.shapeKnown ? "variant" : perPortion === null ? "unit" : undefined;
    const unitCost = options.canViewCost ? (options.costs?.get(recipeItemKey(line)) ?? null) : undefined;
    const view: IngredientLineView = {
      id: line._id,
      productId: line.productId,
      variantId: line.variantId,
      name: item?.name ?? "",
      sku: item?.sku ?? null,
      stockUnit,
      unitId: line.unitId,
      unit,
      qty: line.qty,
      wastePercent: line.wastePercent,
      portionQty: perPortion,
      ...(issue ? { problem: issue } : {}),
    };
    if (options.canViewCost) {
      view.unitCost = unitCost ?? null;
      view.portionCost = perPortion !== null && typeof unitCost === "number" ? perPortion * unitCost : null;
      // A line a sale would leave out costs a portion nothing.
      if (!issue) takes.push({ qty: perPortion ?? 0, unitCost: unitCost ?? null });
    }
    views.push(view);
  }
  if (!options.canViewCost) return { lines: views };
  const { cost, missing } = portionCost(takes);
  return { lines: views, cost: { perPortion: cost, missing } };
}

// ---------------------------------------------------------------------------
// A product's recipes
// ---------------------------------------------------------------------------

async function madeProduct(productId: string, executor: Executor, lock = false) {
  const query = executor
    .select({ _id: products._id, name: products.name, kind: products.kind, trackStock: products.trackStock })
    .from(products)
    .where(eq(products._id, productId))
    .limit(1);
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new NotFoundError("Product");
  const variants = await executor
    .select({ _id: productVariants._id, name: productVariants.name })
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(asc(productVariants.position));
  return { ...row, holdsStock: row.kind === "stock" && row.trackStock !== false, variants };
}

async function recipesVersion(productId: string, executor: Executor): Promise<number> {
  const [row] = await executor.select({ at: max(productRecipes.updatedAt) }).from(productRecipes).where(eq(productRecipes.productId, productId));
  return row?.at ? new Date(row.at).getTime() : 0;
}

/** Recipes and lines by `(product, variant)`, for these made products: the editor's and the costing report's read. */
export async function storedRecipes(productIds: readonly string[], executor: Executor = db) {
  if (productIds.length === 0) return [];
  const recipes = await executor
    .select({ _id: productRecipes._id, productId: productRecipes.productId, variantId: productRecipes.variantId, yieldQty: productRecipes.yieldQty })
    .from(productRecipes)
    .where(inArray(productRecipes.productId, [...productIds]));
  const lines = recipes.length
    ? await executor
        .select({
          _id: productRecipeLines._id,
          recipeId: productRecipeLines.recipeId,
          productId: productRecipeLines.ingredientProductId,
          variantId: productRecipeLines.ingredientVariantId,
          qty: productRecipeLines.qty,
          unitId: productRecipeLines.unitId,
          wastePercent: productRecipeLines.wastePercent,
        })
        .from(productRecipeLines)
        .where(inArray(productRecipeLines.recipeId, recipes.map((recipe) => recipe._id)))
        .orderBy(asc(productRecipeLines.recipeId), asc(productRecipeLines.position))
    : [];
  return recipes.map((recipe) => ({
    _id: recipe._id,
    productId: recipe.productId,
    variantId: recipe.variantId ?? null,
    yieldQty: Number(recipe.yieldQty),
    lines: lines
      .filter((line) => line.recipeId === recipe._id)
      .map((line) => ({ _id: line._id, productId: line.productId, variantId: line.variantId ?? null, qty: Number(line.qty), unitId: line.unitId ?? null, wastePercent: Number(line.wastePercent) })),
  }));
}

/** The recipes' views with what their lines read: the items, the units, the costs now (at a branch, or across them). */
export async function recipeViews(
  recipes: Awaited<ReturnType<typeof storedRecipes>>,
  options: { canViewCost: boolean; locationIds?: readonly string[] | null },
  executor: Executor = db,
): Promise<RecipeView[]> {
  const lines = recipes.flatMap((recipe) => recipe.lines);
  const items = await readIngredientItems(lines, executor);
  const units = await readRecipeUnits(lines.map((line) => line.unitId), executor);
  const costs = options.canViewCost ? await currentUnitCosts([...items.values()], { locationIds: options.locationIds ?? null }, executor) : undefined;
  const views: RecipeView[] = [];
  for (const recipe of recipes) {
    const drawn = await lineViews(recipe.lines, recipe.yieldQty, { canViewCost: options.canViewCost, costs, items, units });
    views.push({ id: recipe._id, variantId: recipe.variantId, yieldQty: recipe.yieldQty, lines: drawn.lines, ...(drawn.cost ? { cost: drawn.cost } : {}) });
  }
  return views;
}

/** A product's recipes as the editor reads them; the product's own first, then its variants' in their order. */
export async function readProductRecipes(id: string, options: { canViewCost: boolean }, executor: Executor = db): Promise<ProductRecipesView> {
  if (!isValidId(id)) throw new NotFoundError("Product");
  const productId = id.toLowerCase();
  const product = await madeProduct(productId, executor);
  const order = new Map(product.variants.map((variant, position) => [variant._id, position]));
  const recipes = (await storedRecipes([productId], executor)).sort(
    (a, b) => (a.variantId === null ? -1 : (order.get(a.variantId) ?? 0)) - (b.variantId === null ? -1 : (order.get(b.variantId) ?? 0)),
  );
  return {
    productId,
    name: product.name,
    kind: product.kind,
    holdsStock: product.holdsStock,
    variants: product.variants.map((variant) => ({ id: variant._id, name: variant.name })),
    recipes: await recipeViews(recipes, { canViewCost: options.canViewCost }, executor),
    version: await recipesVersion(productId, executor),
  };
}

/** One recipe line per ingredient, a sentence for the Activity log ("Beef 150 g, Bun 1 pc; makes 1"). */
function recipeSummary(recipes: ReadonlyArray<{ variantId: string | null; yieldQty: number; lines: readonly CheckedLine[] }>, names: ReadonlyMap<string, string>): string {
  if (recipes.length === 0) return "no recipe";
  return recipes
    .map((recipe) => `${recipe.variantId ? `${names.get(recipe.variantId) ?? recipe.variantId}: ` : ""}${recipe.lines.length} ingredient(s), makes ${recipe.yieldQty}`)
    .join("; ");
}

/**
 * Replaces a product's recipes (an empty list: it is no longer made). The product must keep no stock of its own (a
 * service, or a stock product with Track stock off): 409 `TRACKS_STOCK` otherwise. Pinned to `version`: 412 when the
 * recipes were written since it was read.
 */
export async function saveProductRecipes(id: string, input: SaveRecipesInput, actor: RecipeActor): Promise<ProductRecipesView> {
  if (!isValidId(id)) throw new NotFoundError("Product");
  const productId = id.toLowerCase();
  if (!Array.isArray(input?.recipes)) problem("recipes", "Send the recipes");
  if (input.recipes.length > 1 + 500) problem("recipes", "Too many recipes");
  await withTransaction("recipes.save", async (tx) => {
    const product = await madeProduct(productId, tx, true);
    if (input.version !== undefined && input.version !== null && (await recipesVersion(productId, tx)) !== Number(input.version)) {
      throw changedSinceReadError("recipe");
    }
    if (input.recipes.length > 0) {
      if (!MADE_KINDS.includes(product.kind)) throw new ValidationError({ recipes: ["A combo or a gift card is not made from a recipe"] });
      if (product.holdsStock) {
        throw new ApiError(`${product.name} keeps stock of its own: switch Track stock off and save it first, then give it a recipe`, 409, "TRACKS_STOCK");
      }
    }
    const variantIds = new Set(product.variants.map((variant) => variant._id));
    const seen = new Set<string>();
    const checked: Array<{ variantId: string | null; yieldQty: number; lines: CheckedLine[] }> = [];
    for (const [index, recipe] of input.recipes.entries()) {
      const at = `recipes.${index}`;
      const variantId = idOrNull(recipe?.variantId);
      if (variantId === "invalid" || (variantId !== null && !variantIds.has(variantId))) problem(`${at}.variantId`, `Not a variant of ${product.name}`);
      const key = variantId ?? "";
      if (seen.has(key)) problem(`${at}.variantId`, variantId ? "That variant has a recipe already" : "The product has a recipe already");
      seen.add(key);
      const yieldQty = recipe.yieldQty === null || recipe.yieldQty === undefined ? 1 : Number(recipe.yieldQty);
      if (!Number.isFinite(yieldQty) || yieldQty <= 0 || yieldQty > MAX_RECIPE_YIELD || !decimalsWithin(yieldQty, 6)) {
        problem(`${at}.yieldQty`, "Enter the portions it makes: more than 0, with at most 6 decimals");
      }
      checked.push({ variantId, yieldQty, lines: await checkLines(recipe.lines, `${at}.lines`, productId, tx) });
    }

    const before = await storedRecipes([productId], tx);
    await tx.delete(productRecipes).where(eq(productRecipes.productId, productId));
    const now = new Date();
    for (const recipe of checked) {
      const [row] = await tx
        .insert(productRecipes)
        .values({ productId, variantId: recipe.variantId, yieldQty: recipe.yieldQty, createdAt: now, updatedAt: now })
        .returning({ _id: productRecipes._id });
      await tx.insert(productRecipeLines).values(
        recipe.lines.map((line, position) => ({
          recipeId: row!._id,
          position,
          ingredientProductId: line.productId,
          ingredientVariantId: line.variantId,
          qty: line.qty,
          unitId: line.unitId,
          wastePercent: line.wastePercent,
        })),
      );
    }
    const names = new Map(product.variants.map((variant) => [variant._id, variant.name]));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: RECIPE_AUDIT_RESOURCE,
        resourceId: productId,
        resourceName: product.name,
        changes: {
          summary: `Recipe of ${product.name}: ${recipeSummary(checked, names)}`,
          before: { recipes: recipeSummary(before, names) },
          after: { recipes: recipeSummary(checked, names) },
        },
        metadata: { recipes: checked.map((recipe) => ({ variantId: recipe.variantId, yieldQty: recipe.yieldQty, lines: recipe.lines })) },
      }
    );
  });
  return readProductRecipes(productId, { canViewCost: actor.canViewCost });
}

/**
 * The product service's guard (CG-32, D-465): a made item keeps no stock of its own, so a product with a recipe is
 * not switched to keep stock (Track stock on, or the kind `stock` again with it on) nor made a gift card.
 */
export async function assertMadeItemHoldsNoStock(productId: string, next: { kind?: unknown; trackStock?: unknown }, executor: Executor = db): Promise<void> {
  const holds = (next.kind ?? "stock") === "stock" && next.trackStock !== false;
  const madeKind = MADE_KINDS.includes(String(next.kind ?? "stock"));
  if (!holds && madeKind) return;
  const [recipe] = await executor.select({ _id: productRecipes._id }).from(productRecipes).where(eq(productRecipes.productId, productId)).limit(1);
  if (!recipe) return;
  throw new ValidationError({
    [holds ? "trackStock" : "kind"]: ["This product is made from a recipe and keeps no stock of its own: take its recipe away first"],
  });
}

// ---------------------------------------------------------------------------
// A modifier group's options' ingredients (the restaurant's)
// ---------------------------------------------------------------------------

export interface OptionIngredientsView {
  groupId: string;
  options: Array<{ optionId: string; name: string; isActive: boolean; lines: IngredientLineView[]; cost?: { perPortion: number; missing: number } }>;
}

async function groupOptions(groupId: string, executor: Executor) {
  const options = await executor
    .select({ _id: rstModifierOptions._id, name: rstModifierOptions.name, isActive: rstModifierOptions.isActive })
    .from(rstModifierOptions)
    .where(eq(rstModifierOptions.groupId, groupId))
    .orderBy(asc(rstModifierOptions.position), asc(rstModifierOptions._id));
  return options;
}

/** Each option of a modifier group with what it takes per unit of its line ("Extra cheese": 20 g of cheese). */
export async function readOptionIngredients(id: string, options: { canViewCost: boolean }, executor: Executor = db): Promise<OptionIngredientsView> {
  if (!isValidId(id)) throw new NotFoundError("Modifier group");
  const groupId = id.toLowerCase();
  const [group] = await executor.select({ _id: rstModifierGroups._id }).from(rstModifierGroups).where(eq(rstModifierGroups._id, groupId)).limit(1);
  if (!group) throw new NotFoundError("Modifier group");
  const choices = await groupOptions(groupId, executor);
  const rows = choices.length
    ? await executor
        .select({
          _id: rstModifierOptionIngredients._id,
          optionId: rstModifierOptionIngredients.optionId,
          productId: rstModifierOptionIngredients.ingredientProductId,
          variantId: rstModifierOptionIngredients.ingredientVariantId,
          qty: rstModifierOptionIngredients.qty,
          unitId: rstModifierOptionIngredients.unitId,
          wastePercent: rstModifierOptionIngredients.wastePercent,
        })
        .from(rstModifierOptionIngredients)
        .where(inArray(rstModifierOptionIngredients.optionId, choices.map((choice) => choice._id)))
        .orderBy(asc(rstModifierOptionIngredients.optionId), asc(rstModifierOptionIngredients.position))
    : [];
  const stored: StoredLine[] = rows.map((row) => ({ _id: row._id, productId: row.productId, variantId: row.variantId ?? null, qty: Number(row.qty), unitId: row.unitId ?? null, wastePercent: Number(row.wastePercent) }));
  const items = await readIngredientItems(stored, executor);
  const units = await readRecipeUnits(stored.map((line) => line.unitId), executor);
  const costs = options.canViewCost ? await currentUnitCosts([...items.values()], {}, executor) : undefined;
  const result: OptionIngredientsView["options"] = [];
  for (const choice of choices) {
    const own = stored.filter((line, index) => rows[index]!.optionId === choice._id);
    const drawn = await lineViews(own, 1, { canViewCost: options.canViewCost, costs, items, units });
    result.push({ optionId: choice._id, name: choice.name, isActive: choice.isActive, lines: drawn.lines, ...(drawn.cost ? { cost: drawn.cost } : {}) });
  }
  return { groupId, options: result };
}

/**
 * Sets the ingredients of the options named (an empty list takes an option's away); options left out keep theirs.
 * Each option must be the group's. Recorded under the modifier group.
 */
export async function saveOptionIngredients(
  id: string,
  input: { options: Array<{ optionId: string; lines: IngredientLineInput[] }> },
  actor: RecipeActor,
): Promise<OptionIngredientsView> {
  if (!isValidId(id)) throw new NotFoundError("Modifier group");
  const groupId = id.toLowerCase();
  if (!Array.isArray(input?.options) || input.options.length === 0) problem("options", "Choose the options to set");
  await withTransaction("recipes.options.save", async (tx) => {
    const choices = await groupOptions(groupId, tx);
    if (choices.length === 0) throw new NotFoundError("Modifier group");
    const byId = new Map(choices.map((choice) => [choice._id, choice]));
    const seen = new Set<string>();
    const checked: Array<{ optionId: string; lines: CheckedLine[] }> = [];
    for (const [index, entry] of input.options.entries()) {
      const optionId = idOrNull(entry?.optionId);
      if (!optionId || optionId === "invalid" || !byId.has(optionId)) problem(`options.${index}.optionId`, "Not an option of this group");
      if (seen.has(optionId)) problem(`options.${index}.optionId`, "Each option once");
      seen.add(optionId);
      checked.push({ optionId, lines: Array.isArray(entry.lines) && entry.lines.length === 0 ? [] : await checkLines(entry.lines, `options.${index}.lines`, null, tx) });
    }
    await tx.delete(rstModifierOptionIngredients).where(inArray(rstModifierOptionIngredients.optionId, checked.map((entry) => entry.optionId)));
    const rows = checked.flatMap((entry) =>
      entry.lines.map((line, position) => ({
        optionId: entry.optionId,
        position,
        ingredientProductId: line.productId,
        ingredientVariantId: line.variantId,
        qty: line.qty,
        unitId: line.unitId,
        wastePercent: line.wastePercent,
      })),
    );
    if (rows.length > 0) await tx.insert(rstModifierOptionIngredients).values(rows);
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "modifierGroup",
        resourceId: groupId,
        resourceName: checked.map((entry) => byId.get(entry.optionId)!.name).join(", "),
        changes: { summary: `Ingredients of ${checked.map((entry) => `${byId.get(entry.optionId)!.name} (${entry.lines.length})`).join(", ")}` },
        metadata: { options: checked },
      }
    );
  });
  return readOptionIngredients(groupId, { canViewCost: actor.canViewCost });
}

// ---------------------------------------------------------------------------
// The ingredient picker
// ---------------------------------------------------------------------------

export interface IngredientChoice {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  unit: RecipeUnit;
  notForSale: boolean;
  /** A unit's cost now (cost viewers only); null when none is known. */
  unitCost?: number | null;
}

/**
 * What can be an ingredient: stock products with Track stock on, not archived, each variant on its own; by name or
 * SKU (`search`), or these product ids. At most `limit` rows (variants counted).
 */
export async function searchIngredients(query: { search?: string | null; ids?: readonly string[] | null; limit?: number | null }, options: { canViewCost: boolean }, executor: Executor = db): Promise<IngredientChoice[]> {
  const limit = Math.min(Math.max(1, Number(query.limit ?? 20) || 20), 100);
  const search = String(query.search ?? "").trim();
  const ids = (query.ids ?? []).map((value) => String(value).toLowerCase()).filter((value) => isValidId(value));
  const rows = await executor
    .select({ _id: products._id, notForSale: sql<boolean>`false` })
    .from(products)
    .where(
      and(
        eq(products.kind, "stock"),
        eq(products.trackStock, true),
        ne(products.status, "archived"),
        ids.length > 0 ? inArray(products._id, ids) : undefined,
        search ? or(containsText(products.name, search), containsText(products.sku, search)) : undefined,
      ),
    )
    .orderBy(asc(products.name), asc(products._id))
    .limit(limit);
  if (rows.length === 0) return [];
  const variants = await executor
    .select({ _id: productVariants._id, productId: productVariants.productId })
    .from(productVariants)
    .where(inArray(productVariants.productId, rows.map((row) => row._id)))
    .orderBy(asc(productVariants.productId), asc(productVariants.position));
  const requests: Array<{ productId: string; variantId: string | null }> = rows.flatMap((row) => {
    const own = variants.filter((variant) => variant.productId === row._id);
    return own.length > 0 ? own.map((variant) => ({ productId: row._id, variantId: variant._id as string | null })) : [{ productId: row._id, variantId: null }];
  });
  const items = await readIngredientItems(requests, executor);
  const costs = options.canViewCost ? await currentUnitCosts([...items.values()], {}, executor) : undefined;
  const notForSale = new Map(rows.map((row) => [row._id, row.notForSale]));
  return requests.slice(0, limit).flatMap((request) => {
    const item = items.get(recipeItemKey(request));
    if (!item) return [];
    return [
      {
        productId: item.productId,
        variantId: item.variantId,
        name: item.name,
        sku: item.sku,
        unit: item.unit,
        notForSale: notForSale.get(item.productId) === true,
        ...(options.canViewCost ? { unitCost: costs?.get(recipeItemKey(item)) ?? null } : {}),
      },
    ];
  });
}
