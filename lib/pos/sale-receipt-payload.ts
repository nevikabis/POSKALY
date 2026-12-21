import type { SaleDetail } from "@/lib/sales/sale-read";
import { storedSaleReceiptFigures } from "@/lib/pos/receipt-figures";
import { mergesSameItems } from "@/lib/restaurant/till/receipt-line-groups";
import { nameWithModifiers, nameWithProvider, type ReceiptPrintPayload } from "@/lib/pos/pos-types";
import { fiscalSourceOfSale } from "@/lib/pos/receipt-fiscal-source";
import { receiptOrderNumberOf } from "@/lib/pos/sale-order-number";
import { receiptTableOf } from "@/lib/pos/sale-table";
// posify-cloud (CG-37, D-490): a line sold in a pack prints its packs.
import { receiptLineInPack } from "@/lib/pack-units/pack-receipt";

/**
 * CG3 W4-J2 (W4-T7, G4.9): the digital receipt page's address for a sale, `/{handle}/r/{publicToken}` (the print adds the origin),
 * only while Settings → Receipt has the QR on (`settings.receiptQr`) and the sale has a token; otherwise nothing.
 */
export function receiptLinkOfSale(sale: { publicToken?: string | null }, receiptQr: { handle?: string | null; enabled: boolean } | null | undefined): string | null {
  if (!receiptQr?.enabled || !receiptQr.handle || !sale.publicToken) return null;
  return `/${receiptQr.handle}/r/${sale.publicToken}`;
}

/**
 * RST6b (D-336): the receipt of a sale the server has, built the way the counter builds it (the terminal's
 * `receiptFor`, components/pos/pos-terminal.tsx): shelf prices and every markdown once (till-core's
 * `storedSaleReceiptFigures`), each line's options under its name, the payments by their words, the change and
 * what is still due. Pure; the lines modules add under the totals are the caller's (`receiptExtraLines`). CG-KP (D-473):
 * the order number the customers' board calls, when Settings → Restaurant prints it.
 */
export function receiptPayloadOfSale(
  sale: SaleDetail,
  options: { tenderLabel: (kind: string) => string; extraLines?: ReceiptPrintPayload["extraLines"]; fresh?: boolean; receiptQr?: { handle?: string | null; enabled: boolean } | null; mergeSameItems?: boolean; /** The "Stylist" label's words. */ stylistLabel?: string },
): ReceiptPrintPayload {
  const receiptLink = receiptLinkOfSale(sale as { publicToken?: string | null }, options.receiptQr);
  const change = sale.tenders.reduce((sum, tender) => sum + (tender.change ?? 0), 0);
  // EF-B (D-394): its e-invoicing registration; a fresh sale's receipt waits a few seconds for it.
  const fiscalSource = fiscalSourceOfSale(sale, { wait: options.fresh === true });
  return {
    number: sale.number,
    soldAt: sale.soldAt,
    branchName: sale.locationName,
    registerName: sale.registerName,
    cashierName: sale.cashierName,
    salespersonName: sale.salespersonName || undefined,
    customerName: sale.customerName || undefined,
    ...(sale.customerTaxId ? { customerTaxId: sale.customerTaxId } : {}),
    // RCP (D-676): the same item as one row unless Settings → Receipt says otherwise or the sale is e-invoiced.
    // BT port wave 8: Posify's receipt figures (one argument: it merges no rows); a line's options under its name.
    ...storedSaleReceiptFigures({ ...sale, lines: sale.lines.map((line) => receiptLineInPack({ ...line, name: nameWithProvider(nameWithModifiers(line.name, (line as { modifiers?: ReadonlyArray<{ name: string }> | null }).modifiers), line.provider, options.stylistLabel) })) }),
    payments: sale.tenders.map((tender) => ({ label: options.tenderLabel(tender.method), amount: tender.amount })),
    change,
    due: sale.due,
    dueKind: sale.dueKind ?? null,
    extraLines: options.extraLines,
    localReceiptNumber: sale.localReceiptNumber,
    ...receiptOrderNumberOf(sale),
    ...receiptTableOf(sale),
    ...(fiscalSource ? { fiscalSource } : {}),
    ...(receiptLink ? { receiptLink } : {}),
  };
}
