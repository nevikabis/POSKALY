"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useShell } from "@/components/shell/shell-provider";
import { SERVICE_TRADES } from "@/components/products/product-form/service-trade";

/**
 * A salon's or a clinic's "recipe" is what a service uses up (colour, shampoo, wax, gloves), not a dish's ingredients and
 * portions. So the recipe card and its lines say "Consumables used", "Each service uses" and "consumable" there, under their
 * own keys (`catalog.recipes.salon.<key>`, English below); every other type (a restaurant's dishes) keeps `catalog.recipes`.
 */
export const SALON_RECIPE_WORDS: Readonly<Record<string, string>> = {
  title: "Consumables used",
  description: "What one service uses up (colour, shampoo, wax, gloves). Selling the service takes them off their shelves; it keeps no stock of its own.",
  holdsStock: "{name} keeps stock of its own. A service keeps none: switch Track stock off under Inventory and save, then list what it uses.",
  none: "No consumables yet: selling the service takes nothing off the shelves.",
  start: "Add consumables",
  eachServiceUses: "Each service uses",
  sharedBy: "Shared by",
  services: "services",
  removeRecipe: "Remove these consumables",
  ingredient: "Consumable",
  portionTakes: "A service takes",
  noLines: "No consumables yet.",
  addIngredient: "Add a consumable: search the stock items",
  addVariantRecipe: "Give a variant its own consumables…",
  costPerPortion: "Cost per service",
  missingCosts: "{count} consumable(s) have no cost yet and are left out of it.",
  save: "Save consumables",
  saved: "Consumables saved",
  failed: "The consumables were not saved",
  "problems.yield": "Enter how many services share it, more than 0.",
  "problems.noLines": "List at least one consumable.",
  "problems.tooManyLines": "A service uses at most 50 consumables.",
  "problems.qty": "Enter how much of each consumable, more than 0.",
};

/** Whether the business's recipes are a service's consumables (`SERVICE_TRADES`). */
export function useSalonRecipes(): boolean {
  const industry = useShell()?.industry;
  return industry !== undefined && SERVICE_TRADES.includes(industry);
}

/** The recipe card's words: `catalog.recipes.<key>`, or the salon's own where it has one. Stable across renders. */
export function useRecipeWords() {
  const t = useTranslations("catalog.recipes");
  const say = useFallbackTranslator(useTranslations());
  const salon = useSalonRecipes();
  return useCallback(
    (key: string, values?: Record<string, string | number>): string => {
      const own = salon ? SALON_RECIPE_WORDS[key] : undefined;
      if (own !== undefined) return say(`catalog.recipes.salon.${key}`, own, values);
      return t(key as never, values as never);
    },
    [salon, say, t],
  );
}
