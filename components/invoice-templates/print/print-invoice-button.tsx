"use client";

/**
 * **Print invoice** on a sale's page (D-P06, main-app `e672a85b`): shown only
 * while the Sale invoice category has a default. The sale page reads the
 * sale's print kit on the server (`salePrintKit`, in the viewer's scope), so
 * the click only draws: the context is built here from the `SaleDetail` the
 * page holds (`salePrintPayload` + `buildPrintContext`), the template is
 * measured off-screen and printed through the hidden iframe. When it can't
 * print — the fonts not ready in time, no iframe, anything thrown — a toast
 * says so and `onLegacyPrint` runs (the page's own print). Reads only.
 *
 * The modules' receipt lines (points earned and the balance, a gift card's
 * masked number and what is left on it) print under the totals as on the
 * till's reprint: their slots are registered by importing them, and their
 * words kept current by their label hosts, mounted here as the till mounts
 * them. A sale page never holds a new gift card's code, so none prints.
 *
 * Posmic POS-181 (ef28f4c0d): `category="receipt"` prints the sale on the receipt default instead (a closed hotel bill's receipt,
 * where there is no till): the same kit, context and print, the fallback worded for a receipt.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { GiftCardLabels } from "@/components/pos/gift-cards/receipt-lines";
import { LoyaltyLabels } from "@/components/pos/loyalty/receipt-lines";
import { receiptExtraLines } from "@/components/pos/receipt-slots";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { buildPrintContext } from "@/lib/invoice-templates/context";
import { printTemplate } from "@/lib/invoice-templates/print";
import type { PrintKit } from "@/lib/invoice-templates/print-kit";
import { salePrintPayload } from "@/lib/invoice-templates/print-payload";
import type { SaleDetail } from "@/lib/sales/sale-read";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { measureTemplate } from "./measure-template";

export function PrintInvoiceButton({ sale, kit, onLegacyPrint, category = "invoice" }: { sale: SaleDetail; kit: PrintKit; onLegacyPrint: () => void; category?: "invoice" | "receipt" }) {
  const t = useTranslations("invoiceTemplates.printing");
  const fp = useCurrencyFormatter(sale.currency);
  const [busy, setBusy] = useState(false);

  const fallBack = (reason: string, error?: unknown) => {
    console.warn(`[invoice-templates] sale ${sale.number} printed the standard way: ${reason}`, error ?? "");
    toast.error(category === "receipt" ? t("billFallback") : t("invoiceFallback"));
    onLegacyPrint();
  };

  const print = async () => {
    const { template, words, identity } = kit;
    if (!template || !words || !identity) return onLegacyPrint();
    setBusy(true);
    try {
      const context = buildPrintContext({
        category,
        // Tender names come from the words by kind; the label is only the fallback.
        source: salePrintPayload(sale, { tenderLabel: (method) => method, extraLines: receiptExtraLines(sale, fp) }),
        identity,
        words,
        currency: sale.currency,
        timeZone: kit.timeZone ?? null,
        customer: kit.customer ?? null,
      });
      const measure = await measureTemplate(template, context).catch(() => null);
      const result = await printTemplate({ design: template, context, measure, title: sale.number });
      if (!result.ok) fallBack(result.reason, result.error);
    } catch (error) {
      fallBack("error", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <LoyaltyLabels />
      <GiftCardLabels />
      <Button variant="outline" onClick={() => void print()} disabled={busy} data-action={category === "receipt" ? "print-receipt" : "print-invoice"}>
        {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Printer className="mr-1.5 h-4 w-4" aria-hidden />}
        {category === "receipt" ? t("printReceipt") : t("printInvoice")}
      </Button>
    </>
  );
}
