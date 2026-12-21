import "server-only";

import { eq } from "drizzle-orm";
import { saleLines } from "@/lib/pg/schema";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { roundCost } from "@/lib/inventory/stock-math";
import { recipeItemKey } from "@/lib/recipes/recipe-catalog";
import { ingredientCostsOf, ingredientReturnLines, ingredientStockLines, planIngredientTakes, recipesFor, unitCostWithIngredients, type RecipeSaleLine } from "@/lib/recipes/recipe-depletion";
import { registerSaleHooks, type SaleHookContext, type SaleVoidHookContext } from "@/lib/sales/sale-hooks";
import { recipesDeplete } from "@/lib/recipes/recipe-access";

/**
 * rst-t2 (posmic CG-32, D-465): a restaurant sale's cost of sales. Every sale at a restaurant shop (a tab paid, a counter
 * sale), and at a salon or a clinic (a service's consumables), takes the ingredients of what it made off their shelves (lib/recipes/recipe-depletion.ts: each line's recipe and
 * the options chosen on it), in the sale's transaction, under the sale's own stock key (`<key>:<line id>.i<n>`, so a void
 * puts them back by `ingredientReturnLines`). Below zero always: a kitchen is not exact and a missing ingredient never
 * blocks a sale that already happened. Then each made line's cost snapshot (`sale_lines.unit_cost`) is its ingredients'
 * cost at their average then, a unit's share: the sale's journal (posted after commit) and every profit figure that reads
 * line costs see the same cost of goods.
 */
export async function depleteSaleRecipes({ sale, tx, now, operator }: SaleHookContext): Promise<void> {
  if (!(await recipesDeplete())) return;
  const lines: RecipeSaleLine[] = sale.lines.map((line, index) => ({
    index,
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    kind: line.kind,
    qty: Number(line.qty),
    optionIds: (line.modifiers ?? []).map((modifier) => modifier.optionId).filter(Boolean),
  }));
  if (lines.length === 0) return;
  const plan = await planIngredientTakes(lines, tx);
  if (plan.takes.size === 0) return;
  const { lines: stockLines, owners } = ingredientStockLines(plan, {
    lineIdOf: (index) => String(sale.lines[index]!._id),
    locationId: String(sale.locationId),
    at: now,
    source: { kind: "sale", id: String(sale._id), number: sale.number },
    allowBelowZero: true,
  });
  if (stockLines.length === 0) return;
  const ledger = await applyStockMovements(stockLines, {
    key: sale.stockKey ?? `sale:${String(sale._id)}`,
    actor: { userId: operator.id, name: operator.name },
    channel: "pos",
    allowOversell: true,
    allowExpired: true,
    tx,
    at: now,
  });
  const costs = ingredientCostsOf(ledger.lines.map((line) => ({ owner: owners[line.index]!, line })));
  // A made item holds no stock: the catalogue cost createSale fell back to is not its cost, its ingredients are. A line
  // that only takes its options' ingredients keeps its own cost and adds theirs.
  const recipes = await recipesFor(lines.filter((line) => costs.has(line.index)), tx);
  const made = (line: RecipeSaleLine) => recipes.has(recipeItemKey(line)) || recipes.has(recipeItemKey({ productId: line.productId }));
  for (const [index, ingredientCost] of costs) {
    const line = sale.lines[index];
    if (!line) continue;
    const own = made(lines[index]!) ? undefined : line.unitCost;
    const unitCost = unitCostWithIngredients(own, roundCost(ingredientCost), Number(line.qty));
    if (unitCost === undefined) continue;
    await tx.update(saleLines).set({ unitCost }).where(eq(saleLines._id, String(line._id)));
    line.unitCost = unitCost;
  }
}

/**
 * A void puts each ingredient take back under the same reference (`ingredientReturnLines`), in the void's transaction,
 * beside the void's own lines (`void:<sale id>`; the takes' refs end in `.i<n>`, so they never meet the sale lines').
 * A sale that took none reads one indexed query. Not tied to the restaurant switch: a sale that took ingredients while
 * it was on gets them back whatever it is now.
 */
async function returnSaleIngredients({ sale, tx, operator }: SaleVoidHookContext): Promise<void> {
  const lines = await ingredientReturnLines({ _id: String(sale._id), number: sale.number, stockKey: sale.stockKey ?? null }, { reason: "void", executor: tx });
  if (lines.length === 0) return;
  await applyStockMovements(lines, { key: `void:${String(sale._id)}`, actor: { userId: operator.id, name: operator.name }, allowOversell: true, tx });
}

registerSaleHooks({ name: "restaurant-recipes", onVoid: { inTransaction: returnSaleIngredients } });
