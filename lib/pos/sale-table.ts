import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";

/**
 * The table a restaurant sale was made on, as the server keeps it in the sale's detail (`extras.table`, read from the tab the
 * sale paid): "T4", the name the shop gave the table. Pure: the till's answer, a reprint and the sale's page all read it here.
 * None for a counter or a takeaway sale.
 */
export interface SaleTable {
  id: string;
  name: string;
}

export function saleTableOf(sale: { extras?: unknown } | null | undefined): SaleTable | null {
  const extra = sale?.extras && typeof sale.extras === "object" ? (sale.extras as { table?: unknown }).table : null;
  if (!extra || typeof extra !== "object") return null;
  const { id, name } = extra as Record<string, unknown>;
  const label = typeof name === "string" ? name.trim() : "";
  if (!label) return null;
  return { id: typeof id === "string" ? id : "", name: label };
}

/** The receipt's table: the sale's, for the paper to print after "Table"; nothing for a sale without one. */
export function receiptTableOf(sale: { extras?: unknown } | null | undefined): Pick<ReceiptPrintPayload, "tableName"> {
  const found = saleTableOf(sale);
  return found ? { tableName: found.name } : {};
}
