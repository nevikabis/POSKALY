"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * CG3 W3-T10: the B2B screens' words. `bt("contacts.title", "Contacts")` reads `cg3B2b.contacts.title` from the catalogue
 * (the pending file `packages/i18n/pending/C3B2.en.json` until the owner's translation run) and shows the English given
 * when the key is not there yet.
 */
export function useB2bText() {
  const t = useFallbackTranslator(useTranslations());
  return useCallback((key: string, fallback: string, values?: Record<string, string | number>) => t(`cg3B2b.${key}`, fallback, values), [t]);
}
