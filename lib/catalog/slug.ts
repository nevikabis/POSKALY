/**
 * Slugs for categories and brands: the import's matching key and a stable
 * handle. From main-app's lib/strings.ts (`foldForSlug`, `slugify`) and
 * lib/products/product-slug.ts (never empty, unique by suffix).
 * Dependency-free: the forms preview a slug with the same function.
 */

/**
 * Latin letters NFD leaves whole — they are letters of their own, not a base
 * letter plus an accent — spelled the way their languages write them in ASCII.
 */
const ASCII_SPELLINGS: Record<string, string> = {
  ı: "i",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
  ħ: "h",
};
const UNSPELLED_LETTERS = new RegExp(`[${Object.keys(ASCII_SPELLINGS).join("")}]`, "g");

/**
 * Lower-case text with its Latin letters folded to ASCII, the form every slug
 * is cut from: accents dropped ("Ürün" → "urun") and the letters with no
 * accent to drop spelled out ("ı" → "i", "ß" → "ss"). Other scripts pass
 * through for the caller's filter to drop.
 */
export function foldForSlug(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(UNSPELLED_LETTERS, (letter) => ASCII_SPELLINGS[letter]!);
}

/**
 * URL-safe slug from free text: lower-case ASCII letters and digits, any run
 * of other characters collapsed to a single "-", no leading or trailing dash.
 * `slugify("Summer Sale 2026!")` → `"summer-sale-2026"`.
 */
export function slugify(value: string): string {
  return foldForSlug(value)
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 100);
}

/**
 * The slug a record starts from: the one asked for, else its name, else a
 * prefix and a random tail. Never empty — `slugify` keeps only `a-z0-9`, so a
 * name in a script it drops (বাংলা, العربية, 中文) slugifies to "".
 */
export function slugBase(requested: string | null | undefined, name: string, prefix: string): string {
  return (
    slugify(requested || "") ||
    slugify(name || "") ||
    `${prefix}-${Math.random().toString(36).slice(2, 8)}`
  );
}

/** Escape `value` so it matches itself literally inside a `RegExp`. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The first of `base`, `base-2`, `base-3`… no other record uses. `taken`
 * returns the slugs already starting with `base` (excluding the record being
 * saved), so this costs one read; `pattern` is what such a slug matches.
 */
export async function uniqueSlug(
  base: string,
  taken: (pattern: RegExp, base: string) => Promise<Array<{ slug?: string | null }>>,
): Promise<string> {
  const rows = await taken(new RegExp(`^${escapeRegExp(base)}(-\\d+)?$`), base);
  const used = new Set(rows.map((row) => row.slug));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}
