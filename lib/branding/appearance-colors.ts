/**
 * Custom brand-color helpers shared by the client settings applier (which writes the CSS variables on <html> once the
 * page has the business's settings, and again when an admin edits them), the public pages' own brand frame and the branding
 * editor's preview. Nothing renders them on the server: until the applier runs, the stylesheet's defaults are in effect.
 */

/** True for well-formed CSS hex colors (#RGB, #RGBA, #RRGGBB, #RRGGBBAA). */
export function isValidCssColor(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value.trim())
  );
}

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function channelToHex(value: number): string {
  return clampChannel(value).toString(16).padStart(2, "0");
}

/**
 * Normalize a user-entered color (hex, rgb(), or rgba()) to a hex string the
 * rest of the app understands (`buildCustomColorVars`/`readableForegroundColor`
 * only parse hex). Returns null when the input can't be understood so callers
 * can keep the raw text in the field until it becomes valid. Alpha is dropped —
 * brand primary/secondary/accent are treated as opaque.
 */
export function normalizeColorToHex(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (!value) return null;
  // Plain boolean test (not the `value is string` guard) so the fall-through
  // below keeps `value` typed as string instead of narrowing to `never`.
  if (/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) {
    return value.toLowerCase();
  }

  const rgbMatch = value.match(
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*(?:\d*\.?\d+)\s*%?\s*)?\)$/i,
  );
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch;
    return `#${channelToHex(Number(r))}${channelToHex(Number(g))}${channelToHex(Number(b))}`;
  }

  return null;
}

/**
 * Coerce any stored color into the 7-char `#rrggbb` a native `<input type=color>`
 * requires (it rejects 3/4/8-digit hex, rgb(), or blanks). Falls back to the
 * supplied default so the swatch always has something valid to render.
 */
export function toColorInputValue(value: unknown, fallback = "#000000"): string {
  const hex = normalizeColorToHex(value);
  if (!hex) return fallback;
  let digits = hex.slice(1);
  if (digits.length === 3 || digits.length === 4) {
    digits = digits
      .slice(0, 3)
      .split("")
      .map((d) => d + d)
      .join("");
  }
  return `#${digits.slice(0, 6)}`;
}

/** Hex digits with shorthand expanded: `abc` → `aabbcc`, `abcd` → `aabbccdd`. */
function expandHexDigits(digits: string): string {
  return digits.length <= 4
    ? digits
        .split("")
        .map((d) => d + d)
        .join("")
    : digits;
}

/** YIQ brightness (0–255) of a hex colour's rgb digits. */
function hexBrightness(digits: string): number {
  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000;
}

export type ColorTone = "light" | "dark";

/**
 * Whether a colour reads as a light or a dark surface — or neither: a
 * malformed value has no tone, and a translucent one (alpha under half)
 * shows what sits behind it, so the surface's tone is not the colour's to
 * decide. rgb() input is accepted; the normalizer drops its alpha.
 */
export function colorTone(value: unknown): ColorTone | null {
  const hex = normalizeColorToHex(value);
  if (!hex) return null;
  const digits = expandHexDigits(hex.slice(1));
  if (digits.length === 8 && parseInt(digits.slice(6, 8), 16) < 128) {
    return null;
  }
  return hexBrightness(digits) >= 128 ? "light" : "dark";
}

/** Chroma (0–255): how far a colour sits from grey. Null when malformed. */
export function colorChroma(value: unknown): number | null {
  const hex = normalizeColorToHex(value);
  if (!hex) return null;
  const digits = expandHexDigits(hex.slice(1));
  const channels = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels);
}

/** WCAG relative luminance of a colour's six hex digits. */
function hexLuminance(digits: string): number {
  const channel = (i: number) => {
    const c = parseInt(digits.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/**
 * WCAG contrast ratio (1–21) of two colours, alpha ignored; 1 — no contrast
 * to speak of — when either cannot be read as a colour.
 */
export function contrastRatio(a: unknown, b: unknown): number {
  const hexA = normalizeColorToHex(a);
  const hexB = normalizeColorToHex(b);
  if (!hexA || !hexB) return 1;
  const [l1, l2] = [hexA, hexB]
    .map((hex) => hexLuminance(expandHexDigits(hex.slice(1))))
    .sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** OKLab (L, a, b) of a colour's six hex digits. */
function hexOklab(digits: string): [number, number, number] {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(digits.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * How far apart two colours look (OKLab distance: 0 the same, about 0.02
 * the least an eye tells apart, 1 black to white); null when either cannot
 * be read as a colour.
 */
export function colorDistance(a: unknown, b: unknown): number | null {
  const hexA = normalizeColorToHex(a);
  const hexB = normalizeColorToHex(b);
  if (!hexA || !hexB) return null;
  const [l1, a1, b1] = hexOklab(expandHexDigits(hexA.slice(1)));
  const [l2, a2, b2] = hexOklab(expandHexDigits(hexB.slice(1)));
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/** The card a chart sits on, in each theme (globals.css --card). */
export const CHART_CARD_COLORS = { light: "#ffffff", dark: "#171717" } as const;

/** Two series closer than this read as one slice. */
const CHART_CLOSE_DISTANCE = 0.08;
/** A series under this contrast against the card all but disappears into it. */
const CHART_FAINT_CONTRAST = 1.5;

export type ChartPaletteWarnings = {
  /** Pairs of series (indexes into the palette) too alike to tell apart. */
  close: [number, number][];
  /** Series that fade into the card, in the theme they fade in. */
  faint: { index: number; theme: keyof typeof CHART_CARD_COLORS }[];
};

/**
 * What would make a chart drawn in these colours hard to read: two series
 * nearly the same colour, or a series nearly the card's own. Colours that
 * cannot be read yet (half typed) are skipped.
 */
export function chartPaletteWarnings(palette: readonly (string | undefined)[]): ChartPaletteWarnings {
  const close: [number, number][] = [];
  const faint: ChartPaletteWarnings["faint"] = [];
  palette.forEach((color, index) => {
    if (!normalizeColorToHex(color)) return;
    for (let other = index + 1; other < palette.length; other++) {
      const distance = colorDistance(color, palette[other]);
      if (distance !== null && distance < CHART_CLOSE_DISTANCE) close.push([index, other]);
    }
    for (const theme of ["light", "dark"] as const) {
      if (contrastRatio(color, CHART_CARD_COLORS[theme]) < CHART_FAINT_CONTRAST) faint.push({ index, theme });
    }
  });
  return { close, faint };
}

/**
 * Pick a readable text color for content rendered on top of `hex`, using the
 * YIQ brightness of the color (alpha digits, if any, are ignored). Keeps
 * `bg-primary`/`bg-secondary` text legible whatever brand color an admin
 * configures — a light brand color gets dark text and vice versa.
 */
export function readableForegroundColor(hex: string, refined = false): string {
  const digits = expandHexDigits(hex.trim().slice(1));
  const pick = hexBrightness(digits) >= 128 ? "#1a1a1a" : "#ffffff";
  if (!refined) return pick;
  // YIQ errs on some mid greens and teals (white at under 3:1): there the other words read better, so take them.
  const other = pick === "#ffffff" ? "#1a1a1a" : "#ffffff";
  const fill = `#${digits.slice(0, 6)}`;
  return contrastRatio(pick, fill) < 3 && contrastRatio(other, fill) > contrastRatio(pick, fill) ? other : pick;
}

/** The card surfaces the brand's ink and soft fill are worked out on (globals.css). */
const LIGHT_SURFACE = "#ffffff";
const DARK_SURFACE = "#1b1d22";

/** `a` mixed into `b`: `t` of `a` (0–1), per sRGB channel, as `#rrggbb`. */
export function mixHex(a: string, b: string, t: number): string {
  const da = expandHexDigits(a.replace(/^#/, "")).slice(0, 6);
  const db = expandHexDigits(b.replace(/^#/, "")).slice(0, 6);
  const out = [0, 2, 4].map((i) => {
    const value = parseInt(da.slice(i, i + 2), 16) * t + parseInt(db.slice(i, i + 2), 16) * (1 - t);
    return channelToHex(value);
  });
  return `#${out.join("")}`;
}

/**
 * `hex` moved toward `end` (black on a light surface, white on a dark one) in small steps until words in
 * it read at 4.5:1 on `surface` (on each, when several): the accent's colour for links, chosen rows' words and the current item.
 */
export function readableInk(hex: string, surface: string | readonly string[], end: string): string {
  const surfaces = typeof surface === "string" ? [surface] : surface;
  for (let step = 0; step <= 20; step += 1) {
    const candidate = mixHex(end, hex, step / 20);
    if (surfaces.every((on) => contrastRatio(candidate, on) >= 4.5)) return candidate;
  }
  return end;
}

/**
 * The chart green for a yellow-green accent (a lime, hue 55 to 105): a clean, saturated green that reads on a white card
 * and sits well beside the lime, where the accent's own darker step turns olive. Null for any other colour.
 */
function chartGreenFor(hex: string): string | null {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return null;
  const d = max - min;
  const l = (max + min) / 2;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  return h >= 55 && h <= 105 && s >= 0.35 ? "#16a34a" : null;
}

/**
 * Map the configured appearance colors onto the global CSS variables the app
 * consumes. Blank or malformed values are skipped so a half-typed hex never
 * blanks a variable (the stylesheet default stays in effect instead).
 */
export function buildCustomColorVars(colors: {
  primary?: string;
  secondary?: string;
  accent?: string;
  /** Loading placeholders; unset keeps the stylesheet's neutral grey. */
  skeleton?: string;
  /** Charts' fourth to sixth series; unset keeps the stylesheet's defaults. */
  chart?: readonly (string | undefined)[];
  /**
   * The business has set an accent in the branding editor (`actionColor`): `primary` is then drawn with its words, ink and
   * soft fill worked out for readability (a lime stays readable), and a light accent's first chart series is a green on a
   * light card. Left off (the default), the variables are exactly what they were before the editor: a business that never
   * sets an accent looks as it always did.
   */
  refined?: boolean;
  /** The dark theme; with `refined`, a light accent draws the first series itself there. */
  dark?: boolean;
}): Record<string, string> {
  const vars: Record<string, string> = {};
  const primary = colors.primary?.trim();
  const secondary = colors.secondary?.trim();
  const accent = colors.accent?.trim();
  const skeleton = colors.skeleton?.trim();

  if (isValidCssColor(primary)) {
    // Primary drives the brand color plus the variables derived from it, mirroring
    // the sidebar/ring/chart usage the preset applier previously set. It also backs
    // the *-accent-foreground text so tinted hover/selected surfaces stay readable.
    for (const varName of [
      "--primary",
      "--ring",
      "--chart-1",
      "--sidebar-primary",
      "--sidebar-ring",
      "--accent-foreground",
      "--sidebar-accent-foreground",
    ]) {
      vars[varName] = primary;
    }
    const primaryForeground = readableForegroundColor(primary, colors.refined);
    vars["--primary-foreground"] = primaryForeground;
    vars["--sidebar-primary-foreground"] = primaryForeground;
    const hex = colors.refined ? normalizeColorToHex(primary) : null;
    if (hex) {
      // The accent's words and soft fill (globals.css reads --brand-*): the ink is worked out on the soft fill (a shade
      // off the card), so a chosen chip's words read as well as a link's on the card, a lime accent included.
      const softLight = mixHex(hex, LIGHT_SURFACE, 0.1);
      const softDark = mixHex(hex, DARK_SURFACE, 0.22);
      vars["--brand-ink-light"] = readableInk(hex, [LIGHT_SURFACE, softLight], "#000000");
      vars["--brand-ink-dark"] = readableInk(hex, [DARK_SURFACE, softDark], "#ffffff");
      vars["--brand-soft-light"] = softLight;
      vars["--brand-soft-dark"] = softDark;
      // A light accent (a lime) cannot draw a chart's first series on a white card: there it takes a clean green, or its own
      // ink step; the dark theme draws the accent itself.
      if (!colors.dark && contrastRatio(hex, LIGHT_SURFACE) < 3) vars["--chart-1"] = chartGreenFor(mixHex(hex, hex, 1)) ?? vars["--brand-ink-light"]!;
    }
  }

  if (isValidCssColor(secondary)) {
    vars["--secondary"] = secondary;
    vars["--chart-2"] = secondary;
    vars["--secondary-foreground"] = readableForegroundColor(secondary);
  }

  // Accent backs shadcn's subtle hover/selected surface tokens (bg-accent, dropdown
  // items…; the sidebar's own `--sidebar-accent` stays the kit's neutral). We tint it ~12% so it reads as a surface, not a fill,
  // matching the app's existing accent look; `--accent-color` exposes the raw hex.
  if (isValidCssColor(accent)) {
    const tint = `color-mix(in oklab, ${accent} 12%, transparent)`;
    vars["--accent"] = tint;
    vars["--accent-color"] = accent;
    vars["--chart-3"] = accent;
  }

  // Charts draw their first three series in the brand's colours (above), then these.
  (colors.chart ?? []).forEach((value, index) => {
    const color = value?.trim();
    if (isValidCssColor(color)) vars[`--chart-${index + 4}`] = color;
  });

  // Skeletons used to borrow the accent tint, which on a coloured brand made
  // every loading screen pulse in the brand hue. They read `--skeleton`
  // (globals.css), a neutral grey unless the merchant picks a colour.
  if (isValidCssColor(skeleton)) {
    vars["--skeleton"] = skeleton;
  }

  return vars;
}
