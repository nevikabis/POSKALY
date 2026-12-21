import { REFIRE_REASONS, type RefireReason } from "./restaurant-values";

/**
 * CG-07 (D-460): the marks an item carries on a kitchen ticket, pure. Posmic's `menu-availability.ts` also holds the till's
 * menu-hours and channel rules (`unavailableOf`, menu windows, Posmic's till-core `menu` and `channels`); menu windows and
 * channels are not in this release (docs/port-v1.1/PLAN.md §2), so what is here is what the kitchen display and its
 * re-fire sheet read: the allergens and dietary flags as fixed keys (the screens print a key's word from their own
 * catalogue), and the re-fire reasons.
 *
 * Allergens are the EU's fourteen (Regulation 1169/2011, Annex II); dietary flags a short fixed list. A ticket line
 * carries any of each as the till sent them; keys this list does not know are not shown.
 */

export const ALLERGENS = ["gluten", "crustaceans", "eggs", "fish", "peanuts", "soybeans", "milk", "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const DIETARY_FLAGS = ["vegetarian", "vegan", "halal", "gluten_free", "spicy"] as const;
export type DietaryFlag = (typeof DIETARY_FLAGS)[number];

export { REFIRE_REASONS };
export type { RefireReason };

const isAllergen = (value: unknown): value is Allergen => typeof value === "string" && (ALLERGENS as readonly string[]).includes(value);
const isDietaryFlag = (value: unknown): value is DietaryFlag => typeof value === "string" && (DIETARY_FLAGS as readonly string[]).includes(value);

/** Known keys only, each once, in the catalogue's order. */
function known<T extends string>(order: readonly T[], values: readonly unknown[] | null | undefined, isKey: (value: unknown) => value is T): T[] {
  const present = new Set((values ?? []).filter(isKey));
  return order.filter((key) => present.has(key));
}

/** The marks a product or a ticket line carries, known keys only, in the catalogue's order. */
export function marksOf(item: { allergens?: readonly unknown[] | null; dietary?: readonly unknown[] | null }): { allergens: Allergen[]; dietary: DietaryFlag[] } {
  return { allergens: known(ALLERGENS, item.allergens, isAllergen), dietary: known(DIETARY_FLAGS, item.dietary, isDietaryFlag) };
}

/** Whether there is anything to mark. */
export function hasMarks(item: { allergens?: readonly unknown[] | null; dietary?: readonly unknown[] | null }): boolean {
  const marks = marksOf(item);
  return marks.allergens.length > 0 || marks.dietary.length > 0;
}
