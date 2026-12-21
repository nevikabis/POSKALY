/**
 * Words the delivery log needs that are not translation keys of their own.
 * Client-safe.
 */

/** "low_stock" → "Low stock", "password-reset" → "Password reset": a category no key names yet. */
export function humanizeCategory(category: string): string {
  const words = category.replace(/[_-]+/g, " ").trim();
  if (!words) return category;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A category as a translation key segment: next-intl reads a dot as nesting. */
export function categoryKey(category: string): string {
  return `deliveryLogs.categories.${category.replace(/\./g, "_")}`;
}
