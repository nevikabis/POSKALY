/**
 * The pictures a category can wear instead of an uploaded image: a set of
 * shop-floor icons the app ships with, picked on the category form and shown
 * where the POS lists its categories. A category stores the key (`icon`);
 * components/catalog/category-icon.tsx draws it.
 *
 * Client-safe: no imports. Grouped as the picker shows them.
 */
export const CATEGORY_ICON_GROUPS = [
  {
    key: "food",
    icons: ["grocery", "fruits", "vegetables", "meat", "poultry", "fish", "eggs", "dairy", "bakery", "cakes", "frozen", "ice-cream", "snacks", "sweets", "grains", "cooking", "soup", "fast-food", "salad", "spices"],
  },
  { key: "drinks", icons: ["coffee", "soft-drinks", "water", "juice", "wine", "beer"] },
  { key: "health", icons: ["baby", "health", "pharmacy", "medical", "personal-care", "beauty", "makeup", "bath"] },
  {
    key: "home",
    icons: ["household", "cleaning", "laundry", "kitchen", "appliances", "furniture", "bedding", "lighting", "garden", "plants", "tools", "hardware", "paint"],
  },
  { key: "electronics", icons: ["electronics", "phones", "computers", "audio", "tv", "cameras", "batteries", "cables", "printers"] },
  { key: "fashion", icons: ["clothing", "shoes", "bags", "backpacks", "jewelry", "watches", "eyewear"] },
  { key: "leisure", icons: ["toys", "games", "books", "stationery", "gifts", "party", "flowers", "sports", "outdoor", "bikes", "pets", "pet-food"] },
  { key: "other", icons: ["automotive", "fuel", "tobacco", "office", "services", "general", "store", "offers"] },
] as const;

export type CategoryIconGroup = (typeof CATEGORY_ICON_GROUPS)[number]["key"];
export type CategoryIconKey = (typeof CATEGORY_ICON_GROUPS)[number]["icons"][number];

/** The longest key, for the column and the request schemas. */
export const CATEGORY_ICON_MAX = 40;

const KEYS = new Set<string>(CATEGORY_ICON_GROUPS.flatMap((group) => group.icons));

export function isCategoryIcon(value: unknown): value is CategoryIconKey {
  return typeof value === "string" && KEYS.has(value);
}

/** The key as words ("soft-drinks" → "Soft drinks"), for the picker's tooltips. */
export function categoryIconLabel(key: string): string {
  const words = key.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
