/**
 * Colour helpers for the option editor's swatches: a typed colour name to a
 * hex code, and whether an option's name denotes colour. From main-app's
 * lib/products/color-swatch.ts, the part the option editor uses.
 */

const COLOR_SWATCH_MAP: Record<string, string> = {
  red: "#ef4444",
  blue: "#3b82f6",
  green: "#22c55e",
  yellow: "#eab308",
  orange: "#f97316",
  purple: "#a855f7",
  pink: "#ec4899",
  black: "#171717",
  white: "#ffffff",
  gray: "#6b7280",
  grey: "#6b7280",
  brown: "#92400e",
  navy: "#1e3a8a",
  beige: "#d4c4a8",
  cream: "#fffdd0",
  teal: "#14b8a6",
  cyan: "#06b6d4",
  emerald: "#10b981",
  "light blue": "#93c5fd",
  "dark blue": "#1e40af",
  "light green": "#86efac",
  "dark green": "#166534",
  "light pink": "#fbcfe8",
  "dark pink": "#be185d",
  coral: "#f87171",
  salmon: "#fca5a5",
  maroon: "#7f1d1d",
  olive: "#84cc16",
  mint: "#a7f3d0",
  lavender: "#c4b5fd",
  burgundy: "#881337",
  charcoal: "#374151",
  ivory: "#fef3c7",
  gold: "#fbbf24",
  silver: "#9ca3af",
  rose: "#fb7185",
  peach: "#fed7aa",
  turquoise: "#5eead4",
  tan: "#d6b88e",
  khaki: "#c2b280",
  magenta: "#d946ef",
  lime: "#a3e635",
  indigo: "#6366f1",
  violet: "#8b5cf6",
};

// Reused canvas context for the CSS-name fallback below.
let colorProbeCtx: CanvasRenderingContext2D | null | undefined;

/**
 * Resolve a free-typed colour name to a hex swatch. Prefers the curated map,
 * then falls back to the browser's own CSS colour parser for other valid
 * names. Returns null for names that aren't recognisable colours (e.g.
 * "titanium red") so callers keep their current swatch. Map-only without a
 * `document`.
 */
export function resolveColorNameToHex(name: string): string | null {
  const normalized = name.toLowerCase().trim();
  if (!normalized) return null;

  const mapped = COLOR_SWATCH_MAP[normalized];
  if (mapped) return mapped;

  if (typeof document === "undefined") return null;
  if (colorProbeCtx === undefined) {
    try {
      colorProbeCtx = document.createElement("canvas").getContext("2d");
    } catch {
      colorProbeCtx = null;
    }
  }
  const ctx = colorProbeCtx;
  if (!ctx) return null;

  // An invalid fillStyle is ignored, leaving the previous value in place.
  // Probing against two different defaults means a valid colour yields the
  // same result twice, while an invalid one leaks the two defaults through.
  ctx.fillStyle = "#000000";
  ctx.fillStyle = normalized;
  const first = ctx.fillStyle;
  ctx.fillStyle = "#ffffff";
  ctx.fillStyle = normalized;
  const second = ctx.fillStyle;
  if (first !== second) return null;

  return typeof first === "string" && /^#[0-9a-f]{6}$/i.test(first)
    ? first.toLowerCase()
    : null;
}

/**
 * "Colour" in the app's languages, as a shop names an option: English, then
 * de/fr/nl/af/tr/es, bn, hi, ar, ja/zh, sw, ha, yo, ig, xh/zu. Lower-case;
 * matched as a part of the name ("Frame colour", "Farbe der Hülle").
 */
const COLOUR_WORDS = [
  "color",
  "colour",
  "farbe",
  "couleur",
  "kleur",
  "renk",
  "রং",
  "রঙ",
  "रंग",
  "لون",
  "ألوان",
  "色",
  "rangi",
  "launi",
  "àwọ̀",
  "awọ",
  "agba",
  "umbala",
];

const LATIN_WORD = /^[\p{Script=Latin}]+$/u;

/**
 * True when an option name denotes colour, in any of the app's languages, any
 * case. A Latin-script word must be a word of the name, or start one when it is
 * long enough to say so ("Colours", "Frame colour" — not "Agbada"); other
 * scripts write words without spaces, so a part of the name is enough ("颜色").
 */
export function isColorOptionName(name: string): boolean {
  const normalized = name.trim().toLowerCase().normalize("NFC");
  const words = normalized.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  return COLOUR_WORDS.some((raw) => {
    const word = raw.normalize("NFC");
    return LATIN_WORD.test(word.replace(/\p{M}/gu, ""))
      ? words.some((part) => part === word || (word.length >= 5 && part.startsWith(word)))
      : normalized.includes(word);
  });
}
