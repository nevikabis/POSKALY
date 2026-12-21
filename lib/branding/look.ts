import {
  ACCENT_REFUSED_MESSAGE,
  BRAND_REFUSED_MESSAGE,
  accentFadesInDark,
  accentRefused,
  brandRefused,
  headerWarns,
  lookDigits,
  readableWords,
} from "./look-contrast";
import { isValidCssColor, normalizeColorToHex } from "./appearance-colors";
import { DEFAULT_PRIMARY_COLOR } from "@/config/branding.config";

/**
 * The branding editor's colours: the five a business sets (accent, brand colour, header colour and the two dark twins), where
 * each is stored in `settings.appearance`, the rules a colour must pass, and which colour a screen wears. No React and no
 * network, so the editor, the settings route's validator and the tests share it.
 *
 * Nothing here needs a migration: every key but `primaryColor` is new and reads as empty ("the app's"), so a business that
 * never opens the editor looks exactly as it did.
 *
 * | Editor field        | Stored in                      | Worn by                                                          |
 * | ------------------- | ------------------------------ | ---------------------------------------------------------------- |
 * | Accent              | `appearance.actionColor`       | the back office and the web till (buttons, links, focus, charts) |
 * | Accent, dark theme  | `appearance.actionColorDark`   | the same, in the dark theme                                      |
 * | Brand colour        | `appearance.primaryColor`      | emails, receipts' pages, kiosk, guest and portal pages; the back office when no accent is set |
 * | Brand colour, dark  | `appearance.brandColorDark`    | the same pages in the dark theme                                 |
 * | Header colour       | `appearance.headerColor`       | the preview and `--header-colour` (no screen draws it yet)       |
 */

export const LOOK_COLOUR_KEYS = ["accent", "accentDark", "brandColor", "brandColorDark", "headerColour"] as const;
export type LookColourKey = (typeof LOOK_COLOUR_KEYS)[number];

/** The `settings.appearance` key each colour is stored under. */
export const APPEARANCE_KEY = {
  accent: "actionColor",
  accentDark: "actionColorDark",
  brandColor: "primaryColor",
  brandColorDark: "brandColorDark",
  headerColour: "headerColor",
} as const satisfies Record<LookColourKey, string>;
export type LookAppearanceKey = (typeof APPEARANCE_KEY)[LookColourKey];

/** The part of `settings.appearance` the editor reads. */
export type LookAppearance = Partial<Record<LookAppearanceKey, string | null | undefined>>;

/** The editor's colour fields, `RRGGBB` or the text as typed while it is no colour yet; empty is "the app's". */
export type LookColours = Record<LookColourKey, string>;

// ── The choices ──

/** A ready-made set of colours (Posify's quick themes), `RRGGBB`: each passes the colour rules. */
export const QUICK_THEMES = [
  { key: "lime", accent: "BBE10D", brand: "111111", header: "0B4D30" },
  { key: "forest", accent: "15803D", brand: "14532D", header: "0B4D30" },
  { key: "ocean", accent: "1D4ED8", brand: "1E3A8A", header: "1E40AF" },
  { key: "sunset", accent: "C2410C", brand: "7C2D12", header: "9A3412" },
  { key: "berry", accent: "BE185D", brand: "831843", header: "9D174D" },
  { key: "grape", accent: "6D28D9", brand: "4C1D95", header: "5B21B6" },
  { key: "teal", accent: "0F766E", brand: "134E4A", header: "115E59" },
  { key: "graphite", accent: "334155", brand: "0F172A", header: "1E293B" },
] as const;
export type QuickTheme = (typeof QUICK_THEMES)[number];

/** The design's palette (`--cat-*`, light theme), `RRGGBB`, for the colour popover's Brand view. */
export const PALETTE = [
  { key: "blue", value: "1F5EFF" },
  { key: "green", value: "15803D" },
  { key: "amber", value: "B45309" },
  { key: "red", value: "D42A30" },
  { key: "violet", value: "7C3AED" },
  { key: "cyan", value: "0E7490" },
  { key: "pink", value: "BE185D" },
  { key: "lime", value: "4D7C0F" },
] as const;

// ── Reading a colour field ──

/** What a colour field holds, read: nothing (the app's), a colour, or text that is not one yet. */
export type ParsedColour = { kind: "empty" } | { kind: "colour"; digits: string } | { kind: "invalid" };

export function parseColour(text: string | null | undefined): ParsedColour {
  if (!text?.trim()) return { kind: "empty" };
  // A 1.0 business may hold a shorthand (#abc) or a hex with alpha: both are the colour they spell, opaque.
  const hex = normalizeColorToHex(text);
  const body = hex?.replace(/^#/, "");
  const six = body && body.length <= 4 ? [...body.slice(0, 3)].map((digit) => digit + digit).join("") : body?.slice(0, 6);
  const digits = lookDigits(six ?? text);
  return digits ? { kind: "colour", digits } : { kind: "invalid" };
}

/** The colour as the field shows it once the person leaves it: `RRGGBB` in upper case, or the text as typed while it is no colour. */
export function settledColourText(text: string): string {
  const parsed = parseColour(text);
  return parsed.kind === "colour" ? parsed.digits : text.trim();
}

/** `#rrggbb` of a field's text, or null when it is empty or not a colour. */
export function hexOfColour(text: string | null | undefined): string | null {
  const parsed = parseColour(text);
  return parsed.kind === "colour" ? `#${parsed.digits.toLowerCase()}` : null;
}

/** The editor's fields out of the stored appearance. */
export function coloursOf(appearance: LookAppearance | null | undefined): LookColours {
  const out = {} as LookColours;
  for (const key of LOOK_COLOUR_KEYS) out[key] = settledColourText(appearance?.[APPEARANCE_KEY[key]] ?? "");
  return out;
}

/** The colours whose text differs from the saved copy, by what they come to (`1f5eff` and `#1F5EFF` are one colour). */
export function changedColours(saved: LookAppearance | null | undefined, draft: LookAppearance | null | undefined): LookColourKey[] {
  const was = coloursOf(saved);
  const now = coloursOf(draft);
  return LOOK_COLOUR_KEYS.filter((key) => was[key] !== now[key]);
}

// ── The rules ──

export type ColourProblem = "notAColour" | "accentRefused" | "brandRefused";
export type ColourWarning = "headerLow" | "fadesInDark";

const ACCENT_KEYS: readonly LookColourKey[] = ["accent", "accentDark"];
const BRAND_KEYS: readonly LookColourKey[] = ["brandColor", "brandColorDark"];

/** The colour rule of one field: `accent` and `brand` refuse a save; `header` only warns. */
export function ruleOf(key: LookColourKey): "accent" | "brand" | "header" {
  return ACCENT_KEYS.includes(key) ? "accent" : BRAND_KEYS.includes(key) ? "brand" : "header";
}

/** The words a refused colour is answered with: the editor repeats the settings route's. */
export const REFUSAL_MESSAGES = { accentRefused: ACCENT_REFUSED_MESSAGE, brandRefused: BRAND_REFUSED_MESSAGE } as const;

/** A colour's verdict: the reason it blocks Save, the warning it earns, and which words read on it and by how much. */
export interface ColourVerdict {
  problem: ColourProblem | null;
  warning: ColourWarning | null;
  /** Null while the field is empty or not a colour. */
  readable: { words: "white" | "dark"; ratio: number } | null;
}

/**
 * The verdict of a field's text. `colours` is the whole draft (an accent with no dark twin is checked against the dark
 * surface). A colour the business already saved never blocks Save, whatever its ratio: a 1.0 shop's brand colour stays as it
 * is until the person changes it; the readout still says how it reads.
 */
export function verdictOf(key: LookColourKey, text: string, colours: LookColours, saved: LookColours): ColourVerdict {
  const parsed = parseColour(text);
  if (parsed.kind === "empty") return { problem: null, warning: null, readable: null };
  if (parsed.kind === "invalid") return { problem: "notAColour", warning: null, readable: null };
  const { digits } = parsed;
  const readable = readableWords(digits);
  const rule = ruleOf(key);
  const kept = settledColourText(saved[key]) === digits;
  if (rule === "accent" && accentRefused(digits)) return { problem: kept ? null : "accentRefused", warning: null, readable };
  if (rule === "brand" && brandRefused(digits)) return { problem: kept ? null : "brandRefused", warning: null, readable };
  if (rule === "header" && headerWarns(digits)) return { problem: null, warning: "headerLow", readable };
  if (key === "accent" && parseColour(colours.accentDark).kind === "empty" && accentFadesInDark(digits)) {
    return { problem: null, warning: "fadesInDark", readable };
  }
  return { problem: null, warning: null, readable };
}

/** The first problem of each field that would stop a save, by field. */
export function problemsOf(colours: LookColours, saved: LookColours): Partial<Record<LookColourKey, ColourProblem>> {
  const out: Partial<Record<LookColourKey, ColourProblem>> = {};
  for (const key of LOOK_COLOUR_KEYS) {
    const { problem } = verdictOf(key, colours[key], colours, saved);
    if (problem) out[key] = problem;
  }
  return out;
}

// ── Setting a draft ──

/** The appearance values a quick theme sets: accent, brand colour, header colour, and the dark twins cleared. */
export function themePatch(theme: Pick<QuickTheme, "accent" | "brand" | "header">): Record<LookAppearanceKey, string> {
  return {
    actionColor: `#${theme.accent.toLowerCase()}`,
    actionColorDark: "",
    primaryColor: `#${theme.brand.toLowerCase()}`,
    brandColorDark: "",
    headerColor: `#${theme.header.toLowerCase()}`,
  };
}

/** The quick theme the draft's accent, brand colour and header colour make, if any (the dark twins are not part of it). */
export function quickThemeOf(colours: LookColours): QuickTheme | null {
  const digits = (text: string) => {
    const parsed = parseColour(text);
    return parsed.kind === "colour" ? parsed.digits : "";
  };
  return QUICK_THEMES.find((theme) => digits(colours.accent) === theme.accent && digits(colours.brandColor) === theme.brand && digits(colours.headerColour) === theme.header) ?? null;
}

/**
 * What the editor sends for the colours: each stored as `#rrggbb`, a cleared one as empty. A brand colour cleared is the
 * app's own (`primaryColor` is never empty: every reader of it takes a colour). Half-typed text is left as it is; the
 * verdict stops the save before it matters.
 */
export function colourFieldsForSave(appearance: LookAppearance | null | undefined): Record<LookAppearanceKey, string> {
  const out = {} as Record<LookAppearanceKey, string>;
  for (const key of LOOK_COLOUR_KEYS) {
    const stored = APPEARANCE_KEY[key];
    const parsed = parseColour(appearance?.[stored] ?? "");
    out[stored] = parsed.kind === "colour" ? `#${parsed.digits.toLowerCase()}` : parsed.kind === "empty" ? (key === "brandColor" ? DEFAULT_PRIMARY_COLOR.toLowerCase() : "") : (appearance?.[stored] ?? "");
  }
  return out;
}

// ── Which colour a screen wears ──

/** Where the colours are drawn: the back office and the web till ("staff"), or a page a customer opens ("customer"). */
export type Surface = "staff" | "customer";

/**
 * Whether the business has set an accent that this surface wears (`actionColor`, or its dark twin in the dark theme). Only then is
 * the colour drawn with the readability work of `buildCustomColorVars({ refined })`; the brand colour alone is drawn as it always was.
 */
export function accentIsSet(appearance: LookAppearance | null | undefined, surface: Surface, dark: boolean): boolean {
  if (surface !== "staff") return false;
  const set = (key: LookAppearanceKey) => Boolean(appearance?.[key]?.trim() && isValidCssColor(appearance[key]!.trim()));
  return set("actionColor") || (dark && set("actionColorDark"));
}

/**
 * The colour a surface draws its accent (`--primary`, `--action`) in, in a theme. Staff screens wear the accent, then the
 * brand colour when no accent is set; customer pages wear the brand colour. A dark twin applies in the dark theme where set.
 */
export function surfaceColour(appearance: LookAppearance | null | undefined, surface: Surface, dark: boolean): string | undefined {
  const value = (key: LookAppearanceKey) => {
    const text = appearance?.[key]?.trim();
    return text && isValidCssColor(text) ? text : undefined;
  };
  if (surface === "customer") return (dark ? value("brandColorDark") : undefined) ?? value("primaryColor");
  const accent = (dark ? value("actionColorDark") : undefined) ?? value("actionColor");
  if (accent) return accent;
  return (dark ? value("brandColorDark") : undefined) ?? value("primaryColor");
}
