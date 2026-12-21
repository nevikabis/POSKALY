"use client";

import { useSettingsContext } from "./settings-context";
import type { Settings } from "./types";
import { normalizeColorToHex } from "@/lib/branding/appearance-colors";
import { colourFieldsForSave } from "@/lib/branding/look";

/**
 * Saving the brand touches TWO settings sections: assets live under
 * `general.*` (every consumer reads them there) while colors and the default
 * appearance live under `appearance.*`. Settings → Appearance edits both, so
 * on save it persists whichever of the two is dirty — and only the general
 * keys it owns, so an unrelated half-edited General form can never ride
 * along.
 */
const GENERAL_SAVE_KEYS: Array<keyof Settings["general"]> = [
  "storeName",
  "storeDescription",
  "storeEmail",
  "storePhone",
  "storeAddress",
  "logoUrl",
  "darkModeLogoUrl",
  "faviconUrl",
  "logoVectorUrl",
  "darkModeLogoVectorUrl",
  "faviconVectorUrl",
  "loginSlides",
  "loginSlideSeconds",
  "loginSlideTransition",
  "defaultLanguage",
  "defaultCurrency",
  "supportedLanguages",
];

function pickGeneralForSave(general: Settings["general"]) {
  const out: Record<string, unknown> = {};
  for (const key of GENERAL_SAVE_KEYS) {
    out[key] = general?.[key];
  }
  return out;
}

/**
 * Fold any rgb()/rgba() or shorthand hex the color fields may still hold into
 * a canonical hex before persisting (blur normalizes too, but a save fired
 * before blur could otherwise store a raw rgb string the color pipeline
 * can't read).
 */
function normalizeAppearanceForSave(
  appearance: Settings["appearance"],
) {
  const normalize = (value: string | undefined) =>
    normalizeColorToHex(value) ?? value;
  return {
    ...appearance,
    // The accent, the brand colour, the header colour and the dark twins (lib/branding/look.ts): each `#rrggbb`, cleared as empty.
    ...colourFieldsForSave(appearance),
    secondaryColor: normalize(appearance?.secondaryColor),
    accentColor: normalize(appearance?.accentColor),
    // Empty stays empty: the chart colour falls back to its default.
    chartColor4: appearance?.chartColor4 ? normalize(appearance.chartColor4) : "",
    chartColor5: appearance?.chartColor5 ? normalize(appearance.chartColor5) : "",
    chartColor6: appearance?.chartColor6 ? normalize(appearance.chartColor6) : "",
  };
}

/** Dirty state + a save that writes exactly the sections the brand touched. */
export function useBrandingSave() {
  const { isSaving, dirtySections, saveSection, saveSections } =
    useSettingsContext();

  const isDirty =
    dirtySections.has("appearance") || dirtySections.has("general");

  const save = (settings: Settings): Promise<boolean> => {
    const generalDirty = dirtySections.has("general");
    const appearanceDirty = dirtySections.has("appearance");

    // Only one section touched → single-section save (keeps the general
    // tab's currency side effects intact when relevant).
    // A newer copy of either section is merged under this page's edits (the page says so), not asked about.
    const conflict = { conflict: "merge" } as const;
    if (appearanceDirty && !generalDirty) {
      return saveSection(
        "appearance",
        normalizeAppearanceForSave(settings.appearance),
        conflict,
      );
    }
    if (generalDirty && !appearanceDirty) {
      return saveSection("general", pickGeneralForSave(settings.general), conflict);
    }
    if (generalDirty && appearanceDirty) {
      return saveSections(
        {
          general: pickGeneralForSave(settings.general),
          appearance: normalizeAppearanceForSave(settings.appearance),
        },
        conflict,
      );
    }
    return Promise.resolve(true);
  };

  return { isDirty, isSaving, save };
}
