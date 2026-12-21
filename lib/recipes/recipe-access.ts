import "server-only";

import { getBusinessType, hasFeature } from "@/lib/business-type";
import { isServiceTrade } from "@/lib/business-type/service-trades";
import { featureRefusal, RESTAURANT_FEATURE } from "@/lib/restaurant/port-deps";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";

/**
 * Who keeps recipes: a restaurant-type shop (its dishes' ingredients), and a salon or a clinic (what a service uses up:
 * colour, shampoo, wax, gloves). Recipes are read and written through /api/restaurant/recipes either way.
 */

/** A salon or a clinic: its services' consumables. */
export async function serviceTradeShop(): Promise<boolean> {
  return isServiceTrade(await getBusinessType());
}

/** Whether the business may keep recipes (the product form's card, the recipe routes). */
export async function recipesOffered(): Promise<boolean> {
  return (await hasFeature(RESTAURANT_FEATURE)) || (await serviceTradeShop());
}

/** `recipesOffered`, for a route: the restaurant's refusal (403) when the business keeps none. */
export async function assertRecipesOffered(): Promise<void> {
  if (!(await recipesOffered())) throw featureRefusal(RESTAURANT_FEATURE);
}

/** Whether a sale takes its lines' ingredients off the shelves: a restaurant switched on, or a salon or a clinic. */
export async function recipesDeplete(): Promise<boolean> {
  return (await restaurantOn()) || (await serviceTradeShop());
}
