"use client";

import { useEffect, useLayoutEffect } from "react";
import { useParams } from "next/navigation";
import { usePathname } from "@/hooks/use-locale-navigation";
import {
  type InitialAppearanceSettings,
  useAppSettings,
  useHydrateAppSettingsStore,
  applyCustomColors,
} from "@/stores/app-settings";
import { getLocaleDirection, isValidLocale } from "@/config/i18n.config";
import { isDashboardPath } from "@/lib/navigation/dashboard-path";
import { accentIsSet, surfaceColour } from "@/lib/branding/look";
import { useTheme } from "@/providers/theme-provider";
import { DEFAULT_PRIMARY_COLOR, DEFAULT_PRIMARY_COLOR_DARK } from "@/config/branding.config";

/**
 * SettingsApplier
 * Applies the store's brand colours everywhere, and the viewer's own
 * dashboard preferences (contrast, right-to-left) on the dashboards only.
 * It should be rendered once at the root of the application.
 *
 * Light/dark is not handled here: the ThemeProvider takes the store's default
 * as its own and keeps a visitor's choice once they make one.
 */
export function SettingsApplier({
  initialAppearanceSettings,
}: {
  initialAppearanceSettings?: InitialAppearanceSettings;
}) {
  const hasHydratedAppSettings = useHydrateAppSettingsStore();
  const {
    contrast,
    primaryColor,
    secondaryColor,
    accentColor,
    chartColors,
    actionColor,
    actionColorDark,
    brandColorDark,
    surface,
    rtl,
    hydrateFromDb,
    loadFromDb,
  } = useAppSettings();
  const onDashboard = isDashboardPath(usePathname());
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  const params = useParams();
  const localeParamRaw = (
    params as Record<string, string | string[] | undefined>
  )?.locale;
  const localeParam = Array.isArray(localeParamRaw)
    ? localeParamRaw[0]
    : localeParamRaw;

  useEffect(() => {
    if (!hasHydratedAppSettings) return;
    if (initialAppearanceSettings) {
      hydrateFromDb(initialAppearanceSettings);
      return;
    }
    void loadFromDb();
  }, [
    hasHydratedAppSettings,
    hydrateFromDb,
    initialAppearanceSettings,
    loadFromDb,
  ]);

  // The page's direction is its language's. The viewer's right-to-left
  // preference turns a dashboard around, never the storefront: shoppers read
  // the store in the direction of the language they browse in.
  useEffect(() => {
    const docLang = document.documentElement.getAttribute("lang");

    const autoLocale =
      (typeof docLang === "string" && isValidLocale(docLang) && docLang) ||
      (typeof localeParam === "string" &&
        isValidLocale(localeParam) &&
        localeParam) ||
      null;

    const autoDirection = autoLocale ? getLocaleDirection(autoLocale) : "ltr";
    const direction = rtl && onDashboard ? "rtl" : autoDirection;
    // Setting the same value still re-styles the page; the root layout already
    // rendered the locale's direction.
    if (document.documentElement.getAttribute("dir") !== direction) {
      document.documentElement.setAttribute("dir", direction);
    }
  }, [rtl, localeParam, onDashboard]);

  // High contrast is the viewer's preference, on the dashboards only.
  useEffect(() => {
    const highContrast = contrast && onDashboard;
    const classes = document.documentElement.classList;
    if (classes.contains("high-contrast") !== highContrast) {
      classes.toggle("high-contrast", highContrast);
    }
  }, [contrast, onDashboard]);

  // Apply custom brand colors (primary / secondary / accent) and the charts' further colours to CSS variables. What `--primary`
  // wears depends on the screen and the theme: the back office and the web till wear the accent, a customer's page the brand
  // colour, each with its dark twin in the dark theme (lib/branding/look.ts).
  useLayoutEffect(() => {
    const appearance = { primaryColor, actionColor, actionColorDark, brandColorDark };
    // A business that kept the default blue and set no accent or dark twin gets the lifted blue in the dark theme.
    const keptDefault = dark && !actionColor?.trim() && !brandColorDark?.trim() && primaryColor?.trim().toLowerCase() === DEFAULT_PRIMARY_COLOR.toLowerCase();
    applyCustomColors({
      primary: keptDefault ? DEFAULT_PRIMARY_COLOR_DARK : (surfaceColour(appearance, surface, dark) ?? primaryColor),
      secondary: secondaryColor,
      accent: accentColor,
      chart: chartColors,
      // A business that never set an accent gets the variables it always had.
      refined: accentIsSet(appearance, surface, dark),
      dark,
    });
  }, [primaryColor, secondaryColor, accentColor, chartColors, actionColor, actionColorDark, brandColorDark, surface, dark]);

  return null;
}
