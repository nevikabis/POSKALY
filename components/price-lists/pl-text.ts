"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * CG3 W3-T12: the price-list and supplier-catalogue screens' words. `pt("lists.title", "Price lists")` reads
 * `cg3PriceLists.lists.title` from the catalogue (the pending file `packages/i18n/pending/C3PL.en.json` until the
 * owner's translation run) and shows the English given when the key is not there yet. The currency screens use
 * `cg3Currency.*` (`C3FW.en.json`) through `useFxText`.
 */
export function usePlText() {
  const t = useFallbackTranslator(useTranslations());
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => t(`cg3PriceLists.${key}`, fallback, values), [t]);
}
