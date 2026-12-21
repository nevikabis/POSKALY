import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productRecipeLines, productRecipes, rstModifierOptionIngredients, stockMovements } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { escapeLike } from "@/lib/access/pg-helpers";
import { InsufficientStockError } from "@/lib/inventory/stock-errors";
import { roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { AppliedStockLine, StockLineInput, StockSource } from "@/lib/inventory/stock-types";
import { readIngredientItems, readRecipeUnits, recipeItemKey } from "./recipe-catalog";
import { scaleRecipe } from "./recipe-scale";
import { ingredientOwnerOf, ingredientRef } from "./recipe-values";

/**
 * CG-32 (D-465): what a sale takes from the shelves for what it makes. A sale line of a made item (a product, or a
 * variant, with a recipe: the variant's own, else the product's) takes each ingredient
 *
 *   quantity sold × the line's quantity (in the ingredient's stock unit) ÷ the recipe's yield × (1 + waste)
 *
 * and each option chosen on a line takes its own ingredients per unit sold, whatever the item is made of. A
 * line's takes of one ingredient are one movement. The sale writes them through the one stock writer in its own
 * ledger call and transaction (createSale): `fractional` (a tenth of an egg keeps its six places), and allowed below
 * zero unless Settings → Restaurant says ingredients follow the business's negative-stock policy (a kitchen is not
 * exact: a missing ingredient never blocks the sale; the movement is marked oversold and alerted on). The line's
 * cost is its ingredients' cost at their average then, so cost of goods posts against inventory as any stock line's.
 *
 * A void puts each take back under the same reference (`ingredientReturnLines`); a return of a made item puts
 * nothing back (`madeSaleLines`: food is not resold, the return records it as waste).
 *
 * The plan is read before the sale's transaction, as the sale reads its items; an ingredient that no longer holds
 * stock (Track stock off, another kind), no longer has the variant a line names, or whose unit no longer converts
 * is left out and named for the Activity log, never a reason to refuse the sale.
 */

/** A sale line as the plan reads it. */
export interface RecipeSaleLine {
  /** The line's position among the sale's lines (createSale's `sold`). */
  index: number;
  productId: string;
  variantId: string | null;
  kind: string;
  qty: number;
  /** The options chosen on it, by id. */
  optionIds: readonly string[];
}

/** So much of one ingredient, in its stock unit, that one sale line takes. */
export interface IngredientTake {
  productId: string;
  variantId: string | null;
  /** Positive, six places. */
  qty: number;
  name: string;
  unitSymbol: string;
}

export interface IngredientPlan {
  /** By the line's `index`: its takes, one per ingredient. Lines that take nothing are absent. */
  takes: Map<number, IngredientTake[]>;
  /** What was left out and why, for the Activity log. */
  problems: string[];
}

const EMPTY_PLAN: IngredientPlan = Object.freeze({ takes: new Map(), problems: [] }) as IngredientPlan;

/** The kinds a recipe may make: goods and services, never a gift card or a combo (a combo's parts are its lines). */
export const MADE_KINDS: readonly string[] = ["stock", "service"];

export interface PlanLine {
  productId: string;
  variantId: string | null;
  qty: number;
  unitId: string | null;
  wastePercent: number;
}

/** The recipes these items are made from: each item's variant's own, else its product's. By `recipeItemKey`. BT Catering C3 (D-807): exported, a production plan reads its dishes' recipes by it. */
export async function recipesFor(items: ReadonlyArray<{ productId: string; variantId: string | null }>, executor: Executor): Promise<Map<string, { yieldQty: number; lines: PlanLine[] }>> {
  const productIds = [...new Set(items.map((item) => item.productId))];
  if (productIds.length === 0) return new Map();
  const recipes = await executor
    .select({ _id: productRecipes._id, productId: productRecipes.productId, variantId: productRecipes.variantId, yieldQty: productRecipes.yieldQty })
    .from(productRecipes)
    .where(inArray(productRecipes.productId, productIds));
  if (recipes.length === 0) return new Map();
  const lines = await executor
    .select({
      recipeId: productRecipeLines.recipeId,
      productId: productRecipeLines.ingredientProductId,
      variantId: productRecipeLines.ingredientVariantId,
      qty: productRecipeLines.qty,
      unitId: productRecipeLines.unitId,
      wastePercent: productRecipeLines.wastePercent,
    })
    .from(productRecipeLines)
    .where(inArray(productRecipeLines.recipeId, recipes.map((recipe) => recipe._id)))
    .orderBy(asc(productRecipeLines.recipeId), asc(productRecipeLines.position));
  const linesOf = new Map<string, PlanLine[]>();
  for (const line of lines) {
    linesOf.set(line.recipeId, [
      ...(linesOf.get(line.recipeId) ?? []),
      { productId: line.productId, variantId: line.variantId ?? null, qty: Number(line.qty), unitId: line.unitId ?? null, wastePercent: Number(line.wastePercent) },
    ]);
  }
  const byKey = new Map(recipes.map((recipe) => [recipeItemKey(recipe), recipe]));
  const chosen = new Map<string, { yieldQty: number; lines: PlanLine[] }>();
  for (const item of items) {
    const key = recipeItemKey(item);
    const recipe = byKey.get(key) ?? byKey.get(recipeItemKey({ productId: item.productId, variantId: null }));
    if (recipe) chosen.set(key, { yieldQty: Number(recipe.yieldQty), lines: linesOf.get(recipe._id) ?? [] });
  }
  return chosen;
}

/** Each option's ingredient lines, by option id. */
async function optionIngredientsFor(optionIds: readonly string[], executor: Executor): Promise<Map<string, PlanLine[]>> {
  const ids = [...new Set(optionIds)];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({
      optionId: rstModifierOptionIngredients.optionId,
      productId: rstModifierOptionIngredients.ingredientProductId,
      variantId: rstModifierOptionIngredients.ingredientVariantId,
      qty: rstModifierOptionIngredients.qty,
      unitId: rstModifierOptionIngredients.unitId,
      wastePercent: rstModifierOptionIngredients.wastePercent,
    })
    .from(rstModifierOptionIngredients)
    .where(inArray(rstModifierOptionIngredients.optionId, ids))
    .orderBy(asc(rstModifierOptionIngredients.optionId), asc(rstModifierOptionIngredients.position));
  const byOption = new Map<string, PlanLine[]>();
  for (const row of rows) {
    byOption.set(row.optionId, [
      ...(byOption.get(row.optionId) ?? []),
      { productId: row.productId, variantId: row.variantId ?? null, qty: Number(row.qty), unitId: row.unitId ?? null, wastePercent: Number(row.wastePercent) },
    ]);
  }
  return byOption;
}

/**
 * What each of a sale's lines takes of its ingredients (see the module comment). Reads nothing back for a sale
 * that names no made item and no option with ingredients beyond two indexed reads.
 */
export async function planIngredientTakes(lines: readonly RecipeSaleLine[], executor: Executor = db): Promise<IngredientPlan> {
  const eligible = lines.filter((line) => MADE_KINDS.includes(line.kind) && line.qty > 0);
  if (eligible.length === 0) return EMPTY_PLAN;
  const [recipes, options] = [
    await recipesFor(eligible.map((line) => ({ productId: line.productId, variantId: line.variantId })), executor),
    await optionIngredientsFor(eligible.flatMap((line) => line.optionIds), executor),
  ];
  if (recipes.size === 0 && options.size === 0) return EMPTY_PLAN;

  // Every line each sale line reads: its recipe's, with its yield, then its options' (one portion each).
  const reads = new Map<number, Array<{ line: PlanLine; yieldQty: number }>>();
  for (const sale of eligible) {
    const recipe = recipes.get(recipeItemKey(sale));
    const own = recipe ? recipe.lines.map((line) => ({ line, yieldQty: recipe.yieldQty })) : [];
    const chosen = sale.optionIds.flatMap((optionId) => (options.get(optionId) ?? []).map((line) => ({ line, yieldQty: 1 })));
    if (own.length + chosen.length > 0) reads.set(sale.index, [...own, ...chosen]);
  }
  if (reads.size === 0) return EMPTY_PLAN;

  const all = [...reads.values()].flat();
  const items = await readIngredientItems(all.map(({ line }) => line), executor);
  const unitsById = await readRecipeUnits(all.map(({ line }) => line.unitId), executor);
  const problems = new Set<string>();
  const takes = new Map<number, IngredientTake[]>();
  for (const sale of eligible) {
    const read = reads.get(sale.index);
    if (!read) continue;
    // BT Catering C3 (D-807): the one scaling formula a catering production plan uses too (recipe-scale.ts).
    const kept: IngredientTake[] = scaleRecipe({
      lines: read.map(({ line, yieldQty }) => ({ ...line, yieldQty })),
      portions: sale.qty,
      items,
      units: unitsById,
      problems,
    });
    if (kept.length > 0) takes.set(sale.index, kept);
  }
  return { takes, problems: [...problems] };
}

/**
 * The plan's takes as stock ledger lines (outbound `sale` movements, `fractional`), each under its line's reference
 * and `.i<n>`; `owners[i]` is the sale line (its index) the `i`th line is for. Inside the sale's transaction, where
 * its number is known.
 */
export function ingredientStockLines(
  plan: IngredientPlan,
  options: {
    lineIdOf: (index: number) => string;
    locationId: string;
    at: Date;
    source: StockSource;
    /** Below zero whatever the business's policy (the default; an offline replay always is). */
    allowBelowZero: boolean;
  },
): { lines: StockLineInput[]; owners: number[] } {
  const lines: StockLineInput[] = [];
  const owners: number[] = [];
  for (const [index, takes] of [...plan.takes.entries()].sort(([a], [b]) => a - b)) {
    takes.forEach((take, n) => {
      lines.push({
        productId: take.productId,
        variantId: take.variantId,
        locationId: options.locationId,
        qty: -take.qty,
        kind: "sale",
        ref: ingredientRef(options.lineIdOf(index), n),
        source: options.source,
        at: options.at,
        // A kitchen used what it used: an expired batch is taken as any other (the sale already happened).
        allowExpired: true,
        ...(options.allowBelowZero ? { allowOversell: true } : {}),
      });
      owners.push(index);
    });
  }
  return { lines, owners };
}

/**
 * What each sale line's ingredients cost as the ledger moved them: their units × each one's cost then, the ones
 * whose cost is known (an unknown one books nothing, as for any stock line). By the line's index; a line none of
 * whose takes had a known cost is absent.
 */
export function ingredientCostsOf(applied: ReadonlyArray<{ owner: number; line: AppliedStockLine }>): Map<number, number> {
  const costs = new Map<number, number>();
  for (const { owner, line } of applied) {
    if (typeof line.unitCost !== "number" || !Number.isFinite(line.unitCost)) continue;
    costs.set(owner, (costs.get(owner) ?? 0) + Math.abs(line.qty) * line.unitCost);
  }
  return costs;
}

/** A sale line's unit cost with its ingredients: its own units' cost (none for a made item) and theirs, a unit's share. */
export function unitCostWithIngredients(ownUnitCost: number | undefined, ingredientCost: number | undefined, qty: number): number | undefined {
  if (ingredientCost === undefined || !(qty > 0)) return ownUnitCost;
  return roundCost((ownUnitCost ?? 0) + ingredientCost / qty);
}

/** A sale's ingredient takes as the ledger holds them (its own `sale` movements whose reference ends in `.i<n>`). */
async function saleTakes(sale: { _id: string; stockKey?: string | null }, executor: Executor) {
  if (!sale.stockKey) return [];
  const prefix = `${sale.stockKey}:`;
  const rows = await executor
    .select({
      key: stockMovements.key,
      productId: stockMovements.productId,
      variantId: stockMovements.variantId,
      locationId: stockMovements.locationId,
      qty: stockMovements.qty,
      unitCost: stockMovements.unitCost,
      batches: stockMovements.batches,
    })
    .from(stockMovements)
    .where(and(eq(stockMovements.sourceId, String(sale._id)), eq(stockMovements.kind, "sale"), sql`${stockMovements.key} like ${`${escapeLike(prefix)}%`}`));
  return rows.flatMap((row) => {
    const ref = row.key.slice(prefix.length);
    const owner = ingredientOwnerOf(ref);
    return owner ? [{ ...row, ref, owner }] : [];
  });
}

/**
 * A void's lines putting a sale's ingredient takes back where they came from, at the cost they left at, into the
 * batches they came from, each under its take's reference (the stock true-up reads the sale's movement back by it).
 */
export async function ingredientReturnLines(
  sale: { _id: string; number: string; stockKey?: string | null },
  options: { reason: string; executor: Executor },
): Promise<StockLineInput[]> {
  const takes = await saleTakes(sale, options.executor);
  return takes.map((take) => ({
    productId: take.productId,
    variantId: take.variantId ?? null,
    locationId: take.locationId,
    qty: -Number(take.qty),
    kind: "sale_return" as const,
    ...(take.unitCost !== null && take.unitCost !== undefined ? { unitCost: Number(take.unitCost) } : {}),
    ref: take.ref,
    source: { kind: "sale_return" as const, id: String(sale._id), number: sale.number },
    reason: options.reason,
    fractional: true,
    ...(take.batches && take.batches.length > 0 ? { batches: take.batches.map((portion) => ({ number: portion.number, expiry: portion.expiry ?? null, qty: portion.qty })) } : {}),
    // posify-cloud (CG-40, D-493): under FIFO, back into the cost layers the take left.
    putBackOf: take.key,
  }));
}

/** The sale's lines that were made from ingredients and took none of their own units: what a return puts nothing back for. */
export async function madeSaleLines(sale: { _id: string; stockKey?: string | null }, executor: Executor = db): Promise<Set<string>> {
  if (!sale.stockKey) return new Set();
  const prefix = `${sale.stockKey}:`;
  const rows = await executor
    .select({ key: stockMovements.key })
    .from(stockMovements)
    .where(and(eq(stockMovements.sourceId, String(sale._id)), eq(stockMovements.kind, "sale"), sql`${stockMovements.key} like ${`${escapeLike(prefix)}%`}`));
  const refs = rows.map((row) => row.key.slice(prefix.length));
  const own = new Set(refs.filter((ref) => !ingredientOwnerOf(ref)));
  return new Set(refs.map(ingredientOwnerOf).filter((owner): owner is string => owner !== null && !own.has(owner)));
}

/**
 * The cost of goods a sale's lines booked with their ingredients, by line id, a unit's share: what the sale journal
 * reads (post-events.ts, over `saleStockCostsOf`). `own` holds each line's own movement's unit cost (or null), by reference.
 */
export async function saleCostsWithIngredients(
  sale: { _id: string; stockKey?: string | null; lines: ReadonlyArray<{ _id: unknown; qty: number }> },
  own: ReadonlyMap<string, number | null>,
  executor: Executor = db,
): Promise<Map<string, number | null>> {
  const costs = new Map<string, number | null>([...own].filter(([ref]) => !ingredientOwnerOf(ref)));
  const takes = await saleTakes(sale, executor);
  if (takes.length === 0) return costs;
  const ingredientCost = new Map<string, number>();
  for (const take of takes) {
    const cost = take.unitCost === null || take.unitCost === undefined ? null : Number(take.unitCost);
    if (cost === null || !Number.isFinite(cost)) continue;
    ingredientCost.set(take.owner, (ingredientCost.get(take.owner) ?? 0) + Math.abs(Number(take.qty)) * cost);
  }
  for (const line of sale.lines) {
    const id = String(line._id);
    const total = ingredientCost.get(id);
    if (total === undefined || !(line.qty > 0)) continue;
    costs.set(id, (costs.get(id) ?? 0) + total / line.qty);
  }
  return costs;
}

/**
 * A shortage of a sale's ledger call that names an ingredient (only when ingredients follow the business's
 * negative-stock policy), told on the cart's line of what it was for: "Insufficient stock: Burger takes Beef, 0.1 kg
 * left". The ledger's lines are the sale's own (`ownLines` of them, mapped by `ownCartIndexOf`) and then the
 * ingredients' (`owners`). Null when no ingredient was short: the sale's own mapping answers.
 */
export function ingredientShortageError(
  error: unknown,
  options: {
    ownLines: number;
    owners: readonly number[];
    plan: IngredientPlan;
    ownCartIndexOf: (ledgerIndex: number) => number;
    cartIndexOf: (index: number) => number;
    nameOf: (index: number) => string;
  },
): InsufficientStockError | null {
  if (!(error instanceof InsufficientStockError) || !error.shortages.some((shortage) => shortage.index >= options.ownLines)) return null;
  const named: string[] = [];
  const mapped = new InsufficientStockError(
    error.shortages.map((shortage) => {
      if (shortage.index < options.ownLines) return { ...shortage, index: options.ownCartIndexOf(shortage.index) };
      const owner = options.owners[shortage.index - options.ownLines]!;
      const take = options.plan.takes.get(owner)?.find((entry) => entry.productId === shortage.productId && entry.variantId === shortage.variantId);
      named.push(`${options.nameOf(owner)} takes ${take?.name ?? "an ingredient"}, ${roundQuantity(Math.max(0, shortage.available))} ${take?.unitSymbol ?? ""} left`.trim());
      return { ...shortage, index: options.cartIndexOf(owner), ingredient: true };
    }),
  );
  mapped.message = `Insufficient stock: ${named.join("; ")}`;
  return mapped;
}
