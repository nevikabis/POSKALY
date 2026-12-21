"use client";

import { useSettingsContext } from "@/components/settings/settings-context";
import {
  APPEARANCE_KEY,
  LOOK_COLOUR_KEYS,
  coloursOf,
  parseColour,
  problemsOf,
  settledColourText,
  themePatch,
  verdictOf,
  type ColourProblem,
  type ColourVerdict,
  type LookColourKey,
  type LookColours,
  type QuickTheme,
} from "@/lib/branding/look";
import { useState } from "react";

/**
 * The branding page's colours as the settings form holds them: the draft is `settings.appearance` (the form's own copy, so
 * dirty tracking, the leave guard and Save are the settings' own) and the saved copy is `savedSettings.appearance`.
 * What a colour stores and how it is judged is lib/branding/look.ts; this only reads and writes it.
 */
export interface LookColourEditor {
  /** Each colour as the field shows it: `RRGGBB`, the text as typed while it is no colour yet, or empty ("the app's"). */
  colours: LookColours;
  saved: LookColours;
  set: (key: LookColourKey, text: string) => void;
  /** The field was left: the text settles to the colour it spells, and a half-typed one now shows its problem. */
  settle: (key: LookColourKey, text: string) => void;
  /** A quick theme: its accent, brand colour and header colour, the dark twins cleared. */
  applyTheme: (theme: Pick<QuickTheme, "accent" | "brand" | "header">) => void;
  verdict: (key: LookColourKey) => ColourVerdict;
  /** The problem to show: a complete colour that is refused at once, a half-typed one once it was left. */
  problemFor: (key: LookColourKey) => ColourProblem | null;
  /** The first colour that would stop a save, if any (the page scrolls to it). */
  firstProblem: () => LookColourKey | null;
  /** Every field shows its problem from now on (Save was pressed). */
  showAll: () => void;
}

export function useLookColours(): LookColourEditor {
  const { settings, savedSettings, updateNestedField } = useSettingsContext();
  const [touched, setTouched] = useState<ReadonlySet<LookColourKey>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const colours = coloursOf(settings?.appearance);
  const saved = coloursOf(savedSettings?.appearance);
  const store = (key: LookColourKey, value: string) => updateNestedField(`appearance.${APPEARANCE_KEY[key]}`, value);

  const problemFor = (key: LookColourKey): ColourProblem | null => {
    const found = problemsOf(colours, saved)[key] ?? null;
    if (found === "notAColour") return attempted || touched.has(key) ? found : null;
    return found;
  };

  return {
    colours,
    saved,
    set: store,
    settle: (key, text) => {
      const parsed = parseColour(text);
      // A colour is stored as `#rrggbb`; text that is none stays as typed, for the field to say so.
      store(key, parsed.kind === "colour" ? `#${parsed.digits.toLowerCase()}` : settledColourText(text));
      setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    },
    applyTheme: (theme) => {
      for (const [stored, value] of Object.entries(themePatch(theme))) updateNestedField(`appearance.${stored}`, value);
    },
    verdict: (key) => verdictOf(key, colours[key], colours, saved),
    problemFor,
    firstProblem: () => {
      setAttempted(true);
      const problems = problemsOf(colours, saved);
      return LOOK_COLOUR_KEYS.find((key) => problems[key]) ?? null;
    },
    showAll: () => setAttempted(true),
  };
}
