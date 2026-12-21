import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";

/**
 * CG-KP (D-473): the number a counter sale's customer watches for on the customers' order board, as the server keeps it
 * in the sale's detail (`extras.orderNumber`): the kitchen's order number for the day its tickets share, or a kiosk
 * order's ticket ("A-042"), with whether Settings → Restaurant prints it on the receipt. Pure: the till's answer, a
 * reprint and the sale's page all read it here. None for a sale with nothing for the kitchen or a tab's sale.
 */
export interface SaleOrderNumber {
  number: string;
  source: "kitchen" | "kiosk";
  businessDay: string | null;
  printOnReceipt: boolean;
}

export function saleOrderNumberOf(sale: { extras?: unknown } | null | undefined): SaleOrderNumber | null {
  const extra = sale?.extras && typeof sale.extras === "object" ? (sale.extras as { orderNumber?: unknown }).orderNumber : null;
  if (!extra || typeof extra !== "object") return null;
  const { number, source, businessDay, printOnReceipt } = extra as Record<string, unknown>;
  const value = typeof number === "string" ? number.trim() : typeof number === "number" ? String(number) : "";
  if (!value) return null;
  return { number: value, source: source === "kiosk" ? "kiosk" : "kitchen", businessDay: typeof businessDay === "string" ? businessDay : null, printOnReceipt: printOnReceipt !== false };
}

/** The receipt's order number: the sale's, when Settings → Restaurant prints it; nothing otherwise. */
export function receiptOrderNumberOf(sale: { extras?: unknown } | null | undefined): Pick<ReceiptPrintPayload, "orderNumber"> {
  const found = saleOrderNumberOf(sale);
  return found?.printOnReceipt ? { orderNumber: found.number } : {};
}
