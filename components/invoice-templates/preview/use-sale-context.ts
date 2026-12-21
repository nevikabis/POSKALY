"use client";

/**
 * Loads a real sale's render context for a preview or a test print (D-P14):
 * the sale is named by its number (or the provisional number it was printed
 * with offline) or its id, found through `GET /api/sales?search=`, read with
 * `GET /api/sales/[id]`, and its branch identity, customer lines and words
 * come from `GET /api/sales/[id]/print-kit?locale=`. The context is built here,
 * as every print builds it (`salePrintPayload` + `buildPrintContext`). GET
 * only, inside the viewer's branches (`sales.view`): nothing changes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { buildPrintContext } from "@/lib/invoice-templates/context";
import type { PrintContext } from "@/lib/invoice-templates/context-types";
import type { PrintKit } from "@/lib/invoice-templates/print-kit";
import { salePrintPayload } from "@/lib/invoice-templates/print-payload";
import type { TemplateCategory, TemplateLocale } from "@/lib/invoice-templates/types";
import type { SaleDetail } from "@/lib/sales/sale-read";

export type SaleContextError = "notFound" | "failed";

export type SaleContextState =
  | { status: "idle" }
  | { status: "loading"; ref: string }
  | { status: "loaded"; ref: string; saleId: string; context: PrintContext }
  | { status: "error"; ref: string; error: SaleContextError };

const OBJECT_ID = /^[a-f0-9]{24}$/i;

class LoadError extends Error {
  constructor(readonly code: SaleContextError) {
    super(code);
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
  if (response.status === 404) throw new LoadError("notFound");
  if (!response.ok) throw new LoadError("failed");
  const body = (await response.json()) as { success?: boolean; data?: T };
  if (!body.success || body.data === undefined) throw new LoadError("failed");
  return body.data;
}

/** The sale's id for a number or provisional number (exact match, any case), or an id as given. */
async function resolveSaleId(ref: string, signal?: AbortSignal): Promise<string> {
  if (OBJECT_ID.test(ref)) return ref;
  const page = await getJson<{ data?: Array<{ id: string; number: string; localReceiptNumber?: string }> }>(
    `/api/sales?search=${encodeURIComponent(ref)}&limit=10`,
    signal,
  );
  const wanted = ref.trim().toLowerCase();
  const match = (page.data ?? []).find(
    (sale) => sale.number.toLowerCase() === wanted || sale.localReceiptNumber?.toLowerCase() === wanted,
  );
  if (!match) throw new LoadError("notFound");
  return match.id;
}

export async function loadSaleContext(
  ref: string,
  options: { category: TemplateCategory; locale: TemplateLocale; signal?: AbortSignal },
): Promise<{ saleId: string; context: PrintContext }> {
  const saleId = await resolveSaleId(ref.trim(), options.signal);
  const query = new URLSearchParams({ category: options.category, locale: options.locale });
  const [sale, kit] = await Promise.all([
    getJson<SaleDetail>(`/api/sales/${saleId}`, options.signal),
    getJson<PrintKit>(`/api/sales/${saleId}/print-kit?${query}`, options.signal),
  ]);
  if (!kit.words || !kit.identity) throw new LoadError("failed");
  const context = buildPrintContext({
    category: options.category,
    // Tender names come from the words by kind; the label is only the fallback.
    source: salePrintPayload(sale, { tenderLabel: (method) => method }),
    identity: kit.identity,
    words: kit.words,
    currency: sale.currency,
    timeZone: kit.timeZone ?? null,
    customer: kit.customer ?? null,
  });
  return { saleId, context };
}

/**
 * Only the latest load counts: a new load (or clear, or leaving) aborts the
 * one before it, and an answer that still arrives for it is ignored.
 */
export function useSaleContext(category: TemplateCategory, locale: TemplateLocale) {
  const [state, setState] = useState<SaleContextState>({ status: "idle" });
  const current = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const load = useCallback(
    async (ref: string) => {
      const trimmed = ref.trim();
      if (!trimmed) return;
      cancel();
      const controller = new AbortController();
      current.current = controller;
      setState({ status: "loading", ref: trimmed });
      try {
        const { saleId, context } = await loadSaleContext(trimmed, { category, locale, signal: controller.signal });
        if (current.current !== controller) return;
        setState({ status: "loaded", ref: trimmed, saleId, context });
      } catch (error) {
        if (current.current !== controller) return;
        setState({ status: "error", ref: trimmed, error: error instanceof LoadError ? error.code : "failed" });
      } finally {
        if (current.current === controller) current.current = null;
      }
    },
    [cancel, category, locale],
  );
  const clear = useCallback(() => {
    cancel();
    setState({ status: "idle" });
  }, [cancel]);

  return { state, load, clear };
}
