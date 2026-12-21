import type { CSSProperties } from "react";
import { buildCustomColorVars, readableForegroundColor } from "@/lib/branding/appearance-colors";
import { accentIsSet, surfaceColour, type LookAppearance } from "@/lib/branding/look";
import { DEFAULT_ACCENT_COLOR, DEFAULT_SECONDARY_COLOR } from "@/config/branding.config";

/**
 * What the live preview draws: the draft's colours turned into CSS variables on the preview root, by the same helpers
 * the app wears them with (`surfaceColour`, `buildCustomColorVars`), so a colour that reads one way in the preview reads
 * that way in the back office, on the web till and on a customer's page. Pure: no React, so it is tested as values.
 */

export type PreviewTheme = "light" | "dark";

export type PreviewAppearance = LookAppearance & {
  secondaryColor?: string | null;
  accentColor?: string | null;
};

/** The variables of the preview root: the accent and what draws in it, the brand colour, and the chart's first three series. */
export function previewVars(appearance: PreviewAppearance, theme: PreviewTheme): Record<string, string> {
  const dark = theme === "dark";
  const accent = surfaceColour(appearance, "staff", dark);
  const brand = surfaceColour(appearance, "customer", dark);
  const vars = accent ? buildCustomColorVars({ primary: accent, refined: accentIsSet(appearance, "staff", dark), dark }) : {};
  const out: Record<string, string> = {
    "--pv-accent": accent ?? "var(--action)",
    "--pv-accent-on": accent ? (vars["--primary-foreground"] ?? readableForegroundColor(accent)) : "var(--action-foreground)",
    // Without a set accent the app works the ink and soft fill out from the accent itself (globals.css), so the preview does too.
    "--pv-accent-ink": (dark ? vars["--brand-ink-dark"] : vars["--brand-ink-light"]) ?? (dark ? "color-mix(in oklab, var(--pv-accent) 65%, white)" : "color-mix(in oklab, var(--pv-accent) 75%, black)"),
    "--pv-accent-soft": (dark ? vars["--brand-soft-dark"] : vars["--brand-soft-light"]) ?? `color-mix(in oklab, var(--pv-accent) ${dark ? 20 : 10}%, var(--pv-surface))`,
    "--pv-chart-1": vars["--chart-1"] ?? accent ?? "var(--action)",
    "--pv-chart-2": appearance.secondaryColor?.trim() || DEFAULT_SECONDARY_COLOR,
    "--pv-chart-3": appearance.accentColor?.trim() || DEFAULT_ACCENT_COLOR,
    "--pv-brand": brand ?? "var(--pv-fill)",
    "--pv-brand-on": brand ? readableForegroundColor(brand) : "var(--pv-on-fill)",
  };
  return out;
}

export const previewStyle = (appearance: PreviewAppearance, theme: PreviewTheme) => previewVars(appearance, theme) as CSSProperties;
