/**
 * A product's pack size as its name gives it — "12 fl oz", "5 lb", "24 ct ·
 * 33 oz" — for the till's cards and lists, so a cashier sees the size
 * without reading the whole name. Read off the name because that is where the
 * catalogue keeps it; a name that states none gives null.
 *
 * Client-safe: no imports.
 */

/** The longest size a product may store (`products.size`): a pack size, not a description. */
export const PRODUCT_SIZE_MAX = 40;

/** What the till shows: the size the product stores, else the one its name gives. */
export function productSize(product: { name: string; size?: string | null }): string | null {
  return product.size?.trim() || sizeFromName(product.name);
}

/** Unit spellings, longest first, to the short form shown. */
const UNITS: readonly [string, string][] = [
  ["fl\\.?\\s*oz", "fl oz"],
  ["fluid\\s+ounces?", "fl oz"],
  ["ounces?", "oz"],
  ["oz", "oz"],
  ["lbs?", "lb"],
  ["pounds?", "lb"],
  ["gallons?", "gal"],
  ["gal", "gal"],
  ["kgs?", "kg"],
  ["grams?", "g"],
  ["g", "g"],
  ["ml", "ml"],
  ["lit(?:er|re)s?", "L"],
  ["l", "L"],
  ["count", "ct"],
  ["ct", "ct"],
  ["pack", "pack"],
  ["pk", "pack"],
  ["pieces?", "pcs"],
  ["pcs?", "pcs"],
  ["items?", "pcs"],
  ["refills?", "refills"],
  ["bunch(?:es)?", "bunch"],
  ["each", "each"],
];

const NUMBER = "(\\d+(?:\\.\\d+)?)";
// A number, or a range (a tray's weight), then the unit as its own word: "4.4LBS", "2-Pack", "0.9 - 2.0 lb".
const SIZE = new RegExp(
  `(?<![\\w.])${NUMBER}(?:\\s*[-–]\\s*${NUMBER})?[\\s-]*(${UNITS.map(([pattern]) => pattern).join("|")})(?![\\w])`,
  "gi",
);
const UNIT_MATCHERS = UNITS.map(([pattern, label]) => [new RegExp(`^(?:${pattern})$`, "i"), label] as const);

function unitLabel(spelled: string): string {
  return UNIT_MATCHERS.find(([matcher]) => matcher.test(spelled))?.[1] ?? spelled.toLowerCase();
}

/** The size in a product's name, at most two parts ("24 ct · 33 oz"), or null when it names none. */
export function sizeFromName(name: string): string | null {
  const parts: string[] = [];
  for (const match of name.matchAll(SIZE)) {
    const [, from, to, unit] = match;
    const part = `${to ? `${from}–${to}` : from} ${unitLabel(unit)}`;
    if (!parts.includes(part)) parts.push(part);
    if (parts.length === 2) break;
  }
  if (parts.length) return parts.join(" · ");
  // Meat weighed at the counter, every pack its own weight: "…, Random Weight".
  if (/\brandom\s+weight\b/i.test(name)) return "random wt";
  // Produce sold by the piece or the bunch with no number: "Ginger Root, Each", "Bananas, Bunch".
  const loose = /\b(each|bunch)\b/i.exec(name);
  return loose ? loose[1].toLowerCase() : null;
}
