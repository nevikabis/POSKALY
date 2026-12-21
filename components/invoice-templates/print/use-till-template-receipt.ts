"use client";

/**
 * The till's receipt on the receipt default (§4.8, §4.10), the hook the
 * till's `printReceipt` asks first (main-app's `usePosTemplateReceipt`):
 *
 * - `print(receipt)` resolves `true` when the template went to the printer
 *   (the register's QZ printer, else the browser's print dialog) and `false`
 *   when the till must print its standard receipt: no template in the
 *   snapshot (nothing happens, no toast: D-P02), or any failure — the fonts
 *   not ready in time, no iframe, a render error, anything thrown — after a
 *   toast. **The till never fails to print.**
 * - `html(receipt)` is the template receipt as a document, for the till's
 *   "view receipt" window; null when the standard one should show.
 * - Everything is local: the template and its words ride in the till's
 *   snapshot and the context is built from the receipt payload, so an
 *   offline sale prints the same way. The only requests are the template's
 *   font files, read once (through the service worker's cache when offline)
 *   and carried inside each receipt as `data:` URLs, since the print iframe
 *   is not under the worker. Reading them never holds a receipt past the
 *   till's font limit (4 s). Prints never write anything.
 */
import { useCallback, useEffect, useMemo } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { fontFaceCss } from "@/lib/invoice-templates/fonts";
import { inlineTemplateFontFaces } from "@/lib/invoice-templates/inline-fonts";
import { awaitTemplateFonts, buildPrintDocument, printTemplate } from "@/lib/invoice-templates/print";
import { tenderKindsByLabel, tillReceiptContext, type TillReceiptTemplate } from "@/lib/invoice-templates/till-receipt";
import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";
import { printHtmlOnRegisterPrinter } from "@/lib/pos/receipt-print";
import type { ReceiptTemplate } from "@/lib/settings/sections/receipt";
import { measureTemplate } from "./measure-template";

/** How long a receipt waits for the template fonts before printing the standard one. */
export const TILL_FONT_TIMEOUT_MS = 4000;
const FONT_STYLE_ID = "invoice-template-font-faces";

/**
 * Declares the template faces in this page, so they can be loaded (and
 * cached) ahead of a print: from their files, or from `css` (the inline
 * faces) once those have been read.
 */
export function installTemplateFontFaces(css?: string): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(FONT_STYLE_ID);
  if (existing) {
    if (css && existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = FONT_STYLE_ID;
  style.textContent = css ?? fontFaceCss(window.location.origin);
  document.head.appendChild(style);
}

/** Loads the template faces in this page; false when they can't be had in time (offline and never cached). */
export async function warmTemplateFonts(timeoutMs = TILL_FONT_TIMEOUT_MS): Promise<boolean> {
  if (typeof document === "undefined") return false;
  installTemplateFontFaces();
  return awaitTemplateFonts(document, timeoutMs).catch(() => false);
}

export interface TillTemplateReceiptOptions {
  /** The till's snapshot: its receipt default and the receipt identity (null before the first one). */
  snapshot: { receipt: ReceiptTemplate; receiptTemplate?: TillReceiptTemplate | null } | null | undefined;
  currency: string;
  /** The register's QZ printer, when it has one. */
  printerProfile?: string | null;
  /**
   * The till's own name for a tender kind and the kinds it takes: the
   * receipt payload names tenders in the cashier's language, the template in
   * its own, so each printed name is traced back to its kind.
   */
  tenderLabel?: (kind: string) => string;
  tenderKinds?: ReadonlyArray<{ kind: string }>;
}

export interface TillTemplateReceipt {
  /** Whether a receipt default rides in this till's snapshot. */
  active: boolean;
  print: (receipt: ReceiptPrintPayload | null) => Promise<boolean>;
  html: (receipt: ReceiptPrintPayload | null) => Promise<string | null>;
}

export function useTillTemplateReceipt({ snapshot, currency, printerProfile, tenderLabel, tenderKinds }: TillTemplateReceiptOptions): TillTemplateReceipt {
  const t = useTranslations("invoiceTemplates.printing");
  const kit = snapshot?.receiptTemplate ?? null;
  const receiptIdentity = snapshot?.receipt ?? null;
  const kindsByLabel = useMemo(
    () => (tenderLabel && tenderKinds ? tenderKindsByLabel(tenderKinds.map((each) => each.kind), tenderLabel) : undefined),
    [tenderLabel, tenderKinds],
  );

  // With a template: read the faces now (the service worker keeps the files
  // too), so a receipt can carry them when the line goes down.
  useEffect(() => {
    if (!kit) return;
    void inlineTemplateFontFaces().then(async (css) => {
      if (css) installTemplateFontFaces(css);
      else await warmTemplateFonts(TILL_FONT_TIMEOUT_MS * 2);
    });
  }, [kit]);

  /** The faces (inline when they could be read) and the measured receipt, or null when the fonts can't be had in time. */
  const prepare = useCallback(
    async (receipt: ReceiptPrintPayload) => {
      if (!kit || !receiptIdentity) return null;
      const deadline = Date.now() + TILL_FONT_TIMEOUT_MS;
      const inline = await inlineTemplateFontFaces(undefined, { timeoutMs: TILL_FONT_TIMEOUT_MS });
      if (inline) installTemplateFontFaces(inline);
      else if (!(await warmTemplateFonts(Math.max(0, deadline - Date.now())))) return null;
      const design = kit.template;
      const context = tillReceiptContext(receipt, { kit, receipt: receiptIdentity, currency, tenderKinds: kindsByLabel });
      const measure = await measureTemplate(design, context, { timeoutMs: 1500 }).catch(() => null);
      return { design, context, measure, inline };
    },
    [kit, receiptIdentity, currency, kindsByLabel],
  );

  const print = useCallback(
    async (receipt: ReceiptPrintPayload | null): Promise<boolean> => {
      if (!kit || !receiptIdentity || !receipt) return false;
      const fallBack = (reason: string, error?: unknown) => {
        console.warn(`[invoice-templates] receipt ${receipt.number} printed the standard way: ${reason}`, error ?? "");
        toast.error(t("receiptFallback"));
        return false;
      };
      try {
        const job = await prepare(receipt);
        if (!job) return fallBack("fonts");
        const { design, context, measure, inline } = job;
        const fonts = inline ? { fontFaceCss: inline } : {};
        if (printerProfile) {
          // The register's printer gets the same document, at the template's width.
          const paper = buildPrintDocument({ design, context, measure, title: receipt.number, origin: window.location.origin, ...fonts });
          if (await printHtmlOnRegisterPrinter(paper.html, printerProfile, paper.widthMm)) return true;
        }
        const result = await printTemplate({ design, context, measure, title: receipt.number, fontTimeoutMs: TILL_FONT_TIMEOUT_MS, ...fonts });
        return result.ok ? true : fallBack(result.reason, result.error);
      } catch (error) {
        return fallBack("error", error);
      }
    },
    [kit, receiptIdentity, prepare, printerProfile, t],
  );

  const html = useCallback(
    async (receipt: ReceiptPrintPayload | null): Promise<string | null> => {
      if (!kit || !receipt) return null;
      try {
        const job = await prepare(receipt);
        if (!job) return null;
        const { design, context, measure, inline } = job;
        return buildPrintDocument({ design, context, measure, title: receipt.number, origin: window.location.origin, ...(inline ? { fontFaceCss: inline } : {}) })
          .html;
      } catch {
        return null;
      }
    },
    [kit, prepare],
  );

  return useMemo(() => ({ active: kit !== null && receiptIdentity !== null, print, html }), [kit, receiptIdentity, print, html]);
}
