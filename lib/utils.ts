import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/**
 * The design system's own size, corner and shadow names (app/globals.css), taught to tailwind-merge so that
 * `cn("text-title-3", "text-ink")` keeps both (a size and a colour) and `cn("shadow-card", "shadow-none")` keeps the
 * last; untaught, it reads every custom `text-*` as a colour, and a kit button's `text-ink-fill-foreground` was dropped by
 * the `text-caption` of the tile it sat in (an invisible label). Posmic's `cn` (packages/core/src/utils.ts, D-501) holds the same lists.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["figure-xl", "figure-l", "figure-m", "title-1", "title-2", "title-3", "body", "small", "caption", "micro"] }],
      shadow: [{ shadow: ["card", "e1", "e2", "e3", "e4"] }],
      rounded: [{ rounded: ["control", "tile", "card", "sheet", "panel", "chart", "button", "input", "segment", "badge"] }],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Truncate a string to a maximum number of words, appending "..." when
 * the input exceeds the limit. Useful for fitting long product names
 * inside narrow UI panels (e.g. the POS checkout sidebar).
 *
 * @example
 * truncateByWords("Apple iPhone 15 Pro Max 256GB Blue Titanium", 5)
 * // => "Apple iPhone 15 Pro Max..."
 */
export function truncateByWords(text: string, maxWords: number): string {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return "";
  const words = trimmed.split(/\s+/);
  if (words.length <= maxWords) return trimmed;
  return `${words.slice(0, maxWords).join(" ")}...`;
}

/** A non-null, non-array object — the shape every normalizer reads keys off. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `isRecord`, minus class instances, Dates, Maps and friends: only a literal
 * `{}` (or `Object.create(null)`) passes. What a JSON body can contain.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
}
