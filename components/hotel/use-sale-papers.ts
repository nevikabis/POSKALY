"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { apiClient } from "@/lib/api/client";
import type { PrintKit } from "@/lib/invoice-templates/print-kit";
import { SCHEMA_VERSION, isTemplateLocale, type TemplateCategory } from "@/lib/invoice-templates/types";
import type { SaleDetail } from "@/lib/sales/sale-read";

/** A kit the print button can draw: its template, words and identity are all there. */
export type DrawableKit = PrintKit & { template: NonNullable<PrintKit["template"]>; words: NonNullable<PrintKit["words"]>; identity: NonNullable<PrintKit["identity"]> };

export interface SalePapers {
  sale: SaleDetail;
  receipt: DrawableKit | null;
  invoice: DrawableKit | null;
}

const drawable = (kit: PrintKit): kit is DrawableKit => Boolean(kit.template && kit.words && kit.identity);

/**
 * Posmic POS-181 (ef28f4c0d): the kit a sale prints with in a category: the shop's default, else (asked for in the page's
 * language) the standard preset, so a hotel without a default still prints its bill's invoice and receipt.
 */
async function kitOf(saleId: string, category: Extract<TemplateCategory, "receipt" | "invoice">, language: string): Promise<DrawableKit | null> {
  const path = `/api/sales/${saleId}/print-kit`;
  const own = await apiClient.get<PrintKit>(path, { query: { category } });
  if (drawable(own)) return own;
  const locale = isTemplateLocale(language) ? language : "en";
  const asked = await apiClient.get<PrintKit>(path, { query: { category, locale } });
  if (!asked.words || !asked.identity) return null;
  const { buildPresetDesign, STANDARD_PRESETS } = await import("@/lib/invoice-templates/presets");
  const key = STANDARD_PRESETS[category];
  const design = buildPresetDesign(key, asked.words);
  return { ...asked, template: { ...design, id: `preset:${key}`, category, name: key, isDefault: false, presetKey: key, version: 1, schemaVersion: SCHEMA_VERSION }, words: asked.words, identity: asked.identity };
}

/**
 * Posmic POS-181: a closed hotel bill's final sale with the kits to print it as the till prints a receipt and as the standard
 * invoice (reads only; the sale's page reads the same). `null` while loading or when the sale cannot be read: the bill's own
 * print stays.
 */
export function useSalePapers(saleId: string | null): SalePapers | null {
  const language = useLocale();
  const [papers, setPapers] = useState<SalePapers | null>(null);
  useEffect(() => {
    setPapers(null);
    if (!saleId) return;
    let current = true;
    void Promise.all([apiClient.get<SaleDetail>(`/api/sales/${saleId}`), kitOf(saleId, "receipt", language), kitOf(saleId, "invoice", language)])
      .then(([sale, receipt, invoice]) => {
        if (current) setPapers({ sale, receipt, invoice });
      })
      .catch(() => {
        if (current) setPapers(null);
      });
    return () => {
      current = false;
    };
  }, [saleId, language]);
  return papers;
}
