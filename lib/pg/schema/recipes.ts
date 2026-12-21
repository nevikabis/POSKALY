import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { idPk, idRef, qty, rate, table, timestamps } from "../columns";
import { products, productVariants, units } from "./catalog";
import { rstModifierOptions } from "./restaurant";

/** The most a recipe or modifier ingredient line may add for waste, in percent (posmic vocab/catalog/recipe-rules). Catering port: moved here from wave 8's restaurant schema, which version-1.1 does not carry. */
export const MAX_RECIPE_WASTE_PERCENT = 500;

/**
 * CG-32 (D-465, docs/client-gap-plan.md): what a made item is made of. A product, or one of its variants,
 * made from a recipe holds no stock of its own: selling it takes its ingredients off their shelves through
 * the one stock writer, in the sale's transaction (core's `recipes/recipe-depletion.ts`).
 *
 * - `product_recipes`: one recipe per product (`variant_id` null: every variant without its own follows
 *   it) or per variant, and how many portions it makes (`yield_qty`, default 1).
 * - `product_recipe_lines`: so much of an ingredient (a stock product, or one of its variants) in a unit
 *   of the ingredient's dimension (null: the ingredient's own unit), and the share lost on the way
 *   (`waste_percent`: 10 takes 1.1 times the amount).
 *
 * An ingredient, a variant or a unit a line names cannot be deleted from under it (NO ACTION); a made
 * product or variant takes its recipe with it (CASCADE). The modifier options' own ingredient lines are the
 * restaurant's (`rst_modifier_option_ingredients`, ./restaurant.ts).
 */

export const productRecipes = table(
  "product_recipes",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** Null: the product's own recipe, which every variant without one of its own follows. */
    variantId: idRef(),
    /** The portions (units of the made item) one round of the recipe makes. */
    yieldQty: qty().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    unique("product_recipes_product_variant_key").on(t.productId, t.variantId).nullsNotDistinct(),
    check("product_recipes_yield_check", sql`${t.yieldQty} > 0`),
    foreignKey({ name: "product_recipes_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }).onDelete("cascade"),
    foreignKey({ name: "product_recipes_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }).onDelete(
      "cascade",
    ),
  ],
);

export const productRecipeLines = table(
  "product_recipe_lines",
  {
    _id: idPk(),
    recipeId: idRef().notNull(),
    position: integer().notNull(),
    ingredientProductId: idRef().notNull(),
    /** Null for an ingredient without variants; one with them is named by one variant. */
    ingredientVariantId: idRef(),
    /** In `unit_id`, for one round of the recipe (its whole yield). */
    qty: qty().notNull(),
    /** A unit of the ingredient's stock unit's dimension; null: the ingredient's own unit. */
    unitId: idRef(),
    wastePercent: rate().notNull().default(0),
  },
  (t) => [
    uniqueIndex("product_recipe_lines_recipe_position_key").on(t.recipeId, t.position),
    // An ingredient once a recipe: 2 eggs are one line of 2.
    unique("product_recipe_lines_recipe_item_key").on(t.recipeId, t.ingredientProductId, t.ingredientVariantId).nullsNotDistinct(),
    // "Which recipes use this ingredient": the costing and usage reports, a delete's refusal.
    index("product_recipe_lines_ingredient_idx").on(t.ingredientProductId),
    check("product_recipe_lines_qty_check", sql`${t.qty} > 0`),
    check("product_recipe_lines_waste_check", sql`${t.wastePercent} >= 0 and ${t.wastePercent} <= ${sql.raw(String(MAX_RECIPE_WASTE_PERCENT))}`),
    foreignKey({ name: "product_recipe_lines_recipe_id_fkey", columns: [t.recipeId], foreignColumns: [productRecipes._id] }).onDelete(
      "cascade",
    ),
    foreignKey({ name: "product_recipe_lines_ingredient_product_fkey", columns: [t.ingredientProductId], foreignColumns: [products._id] }),
    foreignKey({
      name: "product_recipe_lines_ingredient_variant_fkey",
      columns: [t.ingredientVariantId],
      foreignColumns: [productVariants._id],
    }),
    foreignKey({ name: "product_recipe_lines_unit_id_fkey", columns: [t.unitId], foreignColumns: [units._id] }),
  ],
);

/**
 * CG-32 (D-465): what an option takes from the shelves, per unit of the line it is on ("Extra cheese": 20 g of
 * cheese): so much of an ingredient (a stock product or one of its variants) in a unit of its dimension (null: the
 * ingredient's own), and the share lost on the way, as a recipe's line (./recipes.ts). Selling the option takes them
 * through the one stock writer in the sale's transaction, whatever the item it is on is made of.
 */
export const rstModifierOptionIngredients = table(
  "rst_modifier_option_ingredients",
  {
    _id: idPk(),
    optionId: idRef().notNull(),
    position: integer().notNull(),
    ingredientProductId: idRef().notNull(),
    ingredientVariantId: idRef(),
    /** In `unit_id`, for one unit of the line the option is on. */
    qty: qty().notNull(),
    unitId: idRef(),
    wastePercent: rate().notNull().default(0),
  },
  (t) => [
    uniqueIndex("rst_modifier_option_ingredients_option_position_key").on(t.optionId, t.position),
    unique("rst_modifier_option_ingredients_option_item_key").on(t.optionId, t.ingredientProductId, t.ingredientVariantId).nullsNotDistinct(),
    index("rst_modifier_option_ingredients_ingredient_idx").on(t.ingredientProductId),
    check("rst_modifier_option_ingredients_qty_check", sql`${t.qty} > 0`),
    check("rst_modifier_option_ingredients_waste_check", sql`${t.wastePercent} >= 0 and ${t.wastePercent} <= ${sql.raw(String(MAX_RECIPE_WASTE_PERCENT))}`),
    foreignKey({ name: "rst_modifier_option_ingredients_option_fkey", columns: [t.optionId], foreignColumns: [rstModifierOptions._id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      name: "rst_modifier_option_ingredients_product_fkey",
      columns: [t.ingredientProductId],
      foreignColumns: [products._id],
    }),
    foreignKey({
      name: "rst_modifier_option_ingredients_variant_fkey",
      columns: [t.ingredientVariantId],
      foreignColumns: [productVariants._id],
    }),
    foreignKey({ name: "rst_modifier_option_ingredients_unit_fkey", columns: [t.unitId], foreignColumns: [units._id] }),
  ],
);
