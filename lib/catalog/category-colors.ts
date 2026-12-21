/**
 * The colours a category can wear on the till's Sell chips and in the
 * category lists (Android v1 W9.T0, needs-server category-colour): a fixed
 * palette of eight, never a free hex value. A category stores the key
 * (`color`); each client draws the key with its own colour role, in light and
 * dark. The order is the swatch row's (screens/10-edit-category.md); the
 * prototype's colour for each key (docs/pos-prototype/src/25-admin-data.js,
 * CAT_COLORS) is noted beside it.
 *
 * The database's CHECK (packages/db/src/schema/catalog.ts, CATEGORY_COLORS)
 * holds the same list: a key added here is added there, with a migration.
 *
 * Client-safe: no imports.
 */
export const CATEGORY_COLORS = [
  "blue", // #1F5EFF
  "green", // #15803D
  "amber", // #B45309
  "red", // #D42A30
  "violet", // #7C3AED
  "cyan", // #0E7490
  "pink", // #BE185D
  "lime", // #4D7C0F
] as const;

export type CategoryColorKey = (typeof CATEGORY_COLORS)[number];

/** The longest key, for the request schemas. */
export const CATEGORY_COLOR_MAX = 20;

const KEYS = new Set<string>(CATEGORY_COLORS);

export function isCategoryColor(value: unknown): value is CategoryColorKey {
  return typeof value === "string" && KEYS.has(value);
}
