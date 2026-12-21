"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * CG3 W4-T8: the displays, queue, branch QR and portal screens' words. `ds("queue.callNext", "Call next")` reads
 * `cg3Ds.queue.callNext` from the catalogue (the pending file `packages/i18n/pending/C3DS.en.json` until the owner's
 * translation run) and shows the English given when the key is not there yet. The pending file lists every key these
 * screens ask for with the same English.
 */
export function useDsText() {
  const t = useFallbackTranslator(useTranslations());
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => t(`cg3Ds.${key}`, fallback, values), [t]);
}

export type DsText = ReturnType<typeof useDsText>;
