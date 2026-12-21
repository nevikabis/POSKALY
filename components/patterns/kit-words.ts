"use client";

import * as React from "react";
import { useTranslations } from "next-intl";

/**
 * The kit's words that the till and nearly every page load first, apart from `KIT_EN` (kit-text.ts), which holds all of them: a part on
 * those pages asks for its own words with `useKitWords`, so it does not bring the words of every pattern along.
 */
export const COMMON_EN = {
  "common.cancel": "Cancel",
  "common.retry": "Retry",
  "common.tryAgain": "Try again",
  "common.faultServer": "Something went wrong on our side. Try again in a moment.",
  "common.faultOffline": "Check the connection and try again.",
} as const;

export const MONEY_EN = {
  "money.currency": "Currency",
  "money.approx": "≈",
  "money.atRate": "at 1 {code} = {rate} {baseCode}",
  "money.rateOf": "Rate of {date}",
  "money.changeRate": "Change rate",
  "money.rate": "Rate",
  "money.reason": "Reason for the change",
  "money.useRate": "Use this rate",
  "money.overridden": "Rate changed · needs approval",
  "money.stale": "Rate is {n, plural, one {# day} other {# days}} old",
  "money.updateRates": "Update rates",
  "money.noRate": "No rate for {code} today",
  "money.addRate": "Add a rate",
  "money.rateError": "Could not load the rate",
} as const;

export type KitValues = Record<string, string | number>;

/**
 * Fills `{name}` and the simple `{n, plural, one {# x} other {# xs}}` form: the same ICU subset the catalogue
 * messages use, so the English here and a translated message behave alike.
 */
export function fillKitText(message: string, values: KitValues = {}): string {
  const plural = /\{(\w+),\s*plural,\s*one\s*\{([^}]*)\}\s*other\s*\{([^}]*)\}\}/g;
  return message
    .replace(plural, (_all, name: string, one: string, other: string) => {
      const n = Number(values[name] ?? 0);
      return (n === 1 ? one : other).replace(/#/g, String(n));
    })
    .replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
}

/** The translator of some of the kit's words: the catalogue's `cg3Kit.<key>` when present, else the English in `words` (a constant). */
export function useKitWords<Words extends Readonly<Record<string, string>>>(words: Words): (key: keyof Words & string, values?: KitValues) => string {
  const t = useTranslations();
  return React.useCallback(
    (key, values) => {
      const full = `cg3Kit.${key}`;
      if (t.has(full)) return t(full, values as never);
      return fillKitText(words[key]!, values);
    },
    [t, words],
  );
}
