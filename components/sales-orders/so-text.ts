"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * CG3 W3-T9: the sales-order screens' words. `st("orders.title", "Sales orders")` reads `cg3SalesOrders.orders.title` from
 * the catalogue (the pending file `packages/i18n/pending/C3SO.en.json` until the owner's translation run) and shows the
 * English given when the key is not there yet, so the screens read well before the run.
 */
export function useSoText() {
  const t = useFallbackTranslator(useTranslations());
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => t(`cg3SalesOrders.${key}`, fallback, values), [t]);
}
