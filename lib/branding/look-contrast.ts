import { contrastRatio as hexContrast } from "./appearance-colors";

/**
 * The branding editor's colour rules, in one place: the settings route refuses a save by them
 * (lib/settings/section-validation.ts) and the editor shows the same verdict before saving
 * (components/settings/sections/appearance/look), so the two cannot disagree. Pure; colours are
 * `RRGGBB` (a leading `#` is taken).
 */

/** WCAG's floor for words (AA). */
export const MIN_TEXT_CONTRAST = 4.5;
/** WCAG's floor for a part of the interface (1.4.11). */
export const MIN_PART_CONTRAST = 3;
/** The design's text in the light theme: an accent may carry it instead of white. */
export const DESIGN_TEXT = "1A1A1A";
/** The dark theme's surface, which a lone light-theme accent is drawn on. */
export const DARK_SURFACE = "1B1D22";

export const WHITE = "FFFFFF";

/** The six digits of an `RRGGBB` or `#RRGGBB`, upper case, or null. */
export function lookDigits(value: string | null | undefined): string | null {
  const digits = (value ?? "").trim().replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(digits) ? digits.toUpperCase() : null;
}

/** WCAG's contrast ratio of two `RRGGBB` colours. */
export function lookContrast(a: string, b: string): number {
  return hexContrast(`#${a.replace(/^#/, "")}`, `#${b.replace(/^#/, "")}`);
}

/** Which words read on a colour, and by how much: white or the design's dark text, whichever is stronger. */
export function readableWords(colour: string): { words: "white" | "dark"; ratio: number } {
  const white = lookContrast(colour, WHITE);
  const dark = lookContrast(colour, DESIGN_TEXT);
  return white >= dark ? { words: "white", ratio: white } : { words: "dark", ratio: dark };
}

/** An accent is refused when neither white nor the design's dark text reads on it. */
export function accentRefused(colour: string): boolean {
  return readableWords(colour).ratio < MIN_TEXT_CONTRAST;
}

/**
 * A brand colour is refused when white words on it fall below 4.5:1 (it is the email button's fill). The settings route holds a
 * changed brand colour (`primaryColor`) and the new dark twin to it; a brand colour a 1.0 business already saved is kept as it is.
 */
export function brandRefused(colour: string): boolean {
  return lookContrast(colour, WHITE) < MIN_TEXT_CONTRAST;
}

/** A header colour only warns: white words on it fall below 4.5:1. */
export function headerWarns(colour: string): boolean {
  return lookContrast(colour, WHITE) < MIN_TEXT_CONTRAST;
}

/** An accent with no dark twin warns when it falls below 3:1 on the dark theme's surface. */
export function accentFadesInDark(colour: string): boolean {
  return lookContrast(colour, DARK_SURFACE) < MIN_PART_CONTRAST;
}

/** The words a refused colour is answered with, which the editor repeats. */
export const BRAND_REFUSED_MESSAGE = "This colour is too light to read on. Choose a darker one.";
export const ACCENT_REFUSED_MESSAGE = "This colour reads neither under white nor under dark text. Choose another.";
