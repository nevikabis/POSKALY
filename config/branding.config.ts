/**
 * The fallback for a business that has not named itself yet (the installer
 * asks for the name, so a running install never shows it). Screens print the
 * business's own name from Settings → General; this is the only place the
 * product's name appears in the app.
 */
export const DEFAULT_STORE_NAME = "Posify";
export const DEFAULT_CURRENCY = "USD";
export const DEFAULT_LANGUAGE = "en";

export const DEFAULT_PRIMARY_COLOR = "#1C45D5";
/** What the default blue becomes in the dark theme (white words 4.6:1, 3.7:1 against the dark surface). Only for a business that kept the default and set no dark twin. */
export const DEFAULT_PRIMARY_COLOR_DARK = "#456CEA";
export const DEFAULT_SECONDARY_COLOR = "#8b5cf6";
export const DEFAULT_ACCENT_COLOR = "#f59e0b";
export const DEFAULT_PRESET_COLOR = "default";

/**
 * Charts draw their series in the brand's primary, secondary and accent
 * colours, then in these three (Settings → Appearance → Chart colours, each
 * empty until the business picks its own); anything past six folds into a
 * grey "Other".
 */
export const CHART_COLOR_KEYS = ["chartColor4", "chartColor5", "chartColor6"] as const;
export type ChartColorKey = (typeof CHART_COLOR_KEYS)[number];
export const DEFAULT_CHART_COLORS: Record<ChartColorKey, string> = {
  chartColor4: "#10b981",
  chartColor5: "#f43f5e",
  chartColor6: "#0ea5e9",
};

/**
 * The only two themes the app renders. Following the OS
 * (`prefers-color-scheme`) is deliberately *not* an option: light is always the
 * default and dark is only ever entered by an explicit choice — the admin
 * setting (`appearance.theme`) or a visitor toggling it in the header.
 */
export type ThemeMode = "light" | "dark";
export const THEME_MODES: readonly ThemeMode[] = ["light", "dark"];
export const DEFAULT_THEME_MODE: ThemeMode = "light";

/**
 * Coerce any stored/incoming theme value to a renderable mode.
 *
 * `"system"` is not a value this app renders: the OS preference is never
 * read, and it folds down to light like every other unrecognized value.
 */
export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === "dark" ? "dark" : DEFAULT_THEME_MODE;
}

/** True only for values this app still renders — legacy `"system"` is not one. */
export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark";
}

/**
 * Paths an app may once have shipped as bundled placeholder icons. None is
 * part of this build, and a settings document holding one of them must be
 * treated as having no favicon at all — otherwise every page, the manifest and
 * every link preview would point at a 404.
 */
const LEGACY_PLACEHOLDER_FAVICONS = new Set([
  "/favicon.ico",
  "/favicon.svg",
  "/pwa/icon.svg",
  "/pwa/icon-192.png",
  "/pwa/icon-512.png",
]);

/**
 * Brand image URLs are the business's own and have no fallback by design: the
 * app never substitutes its own branding. When nothing is configured this
 * returns `undefined` and every consumer (metadata icons, the PWA manifest,
 * `/favicon.ico`, push notifications) simply emits nothing.
 */
function resolveBrandImageUrl(value?: string | null): string | undefined {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url || LEGACY_PLACEHOLDER_FAVICONS.has(url)) {
    return undefined;
  }
  return url;
}

/** Tab/link-preview icon — `general.faviconUrl`. Small by design (32px). */
export function resolveFaviconUrl(value?: string | null): string | undefined {
  return resolveBrandImageUrl(value);
}

/**
 * Installed-app icon — `general.appIconUrl`. Deliberately separate from the
 * favicon: a favicon is a 32px tab glyph, while Chrome only offers to install a
 * PWA when the manifest advertises a *square* icon of at least 192px, so the
 * two cannot be the same asset without breaking one of them.
 */
export function resolveAppIconUrl(value?: string | null): string | undefined {
  return resolveBrandImageUrl(value);
}
