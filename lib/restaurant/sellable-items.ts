import { eq, exists, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productRecipeLines, productRecipes, products, rstModifierOptionIngredients } from "@/lib/pg/schema";

/**
 * rst-t2: what the restaurant's item pickers list as a menu item ("Add to items" on a modifier group, "Mark sold out").
 * Raw materials are not menu items: a product marked "Not for sale", one not on sale (archived, draft), a gift card,
 * and an ingredient (a line of some recipe or of some option's ingredients) that has no recipe of its own: Basmati
 * Rice. Known gap: an item sold as is and also used in a recipe (a bottled drink in a cocktail) is left off too.
 */
export function menuItemConditions(options: { giftCards?: boolean } = {}): SQL[] {
  const inRecipe = exists(db.select({ one: sql`1` }).from(productRecipeLines).where(eq(productRecipeLines.ingredientProductId, products._id)));
  const inOption = exists(
    db.select({ one: sql`1` }).from(rstModifierOptionIngredients).where(eq(rstModifierOptionIngredients.ingredientProductId, products._id)),
  );
  const hasRecipe = exists(db.select({ one: sql`1` }).from(productRecipes).where(eq(productRecipes.productId, products._id)));
  return [
    eq(products.status, "active"),
    eq(products.notForSale, false),
    // Mark sold out keeps a gift card the till sells (its own branch conditions drop them while gift cards are off).
    ...(options.giftCards ? [] : [ne(products.kind, "gift_card")]),
    sql`not ((${inRecipe} or ${inOption}) and not ${hasRecipe})`,
  ];
}
