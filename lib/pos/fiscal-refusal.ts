/**
 * P1-1 (W4-T3 review; Directive 1142 Art. 4(1)(b), 4(3)(c)): a sale the Ministry refused is recorded and paid but has no
 * receipt. The till keeps a dialog open with the sale's number and its recovery (components/pos/fiscal-refusal-dialog.tsx)
 * instead of a toast that sends the cashier to ring the sale up again, which would charge the customer twice.
 *
 * This file is the till's first-load side: it only reads what a refusal says (the error is thrown by lib/pos/fiscal-receipt.ts,
 * which loads on demand, so it is known by its name).
 */

/** The sale the Ministry refused, as the dialog shows it. */
export interface FiscalRefusal {
  saleId: string;
  /** The sale's number, as printed. */
  number: string;
  /** The Ministry's reason when it gave one, else its plain refusal. */
  reason: string;
}

/** The refusal a failed print carries, or null when the failure is anything else (or names no sale to recover). */
export function fiscalRefusalOf(caught: unknown): FiscalRefusal | null {
  if (!(caught instanceof Error) || caught.name !== "FiscalRefusedError") return null;
  const { saleId, number, reason } = caught as Error & { saleId?: unknown; number?: unknown; reason?: unknown };
  if (typeof saleId !== "string" || saleId === "") return null;
  return { saleId, number: typeof number === "string" ? number : "", reason: typeof reason === "string" && reason !== "" ? reason : caught.message };
}
