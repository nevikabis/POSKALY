import { packLineName } from "./pack-unit-rules";

/**
 * Posmic CG-37 (D-490): a stored sale line sold in a pack, as a receipt prints it (a reprint, the till's receipt of a sale
 * the server holds): "Water 500 ml (Carton)", 2 × the pack's price, where the line keeps 48 pieces at the piece's.
 * The line's amount is the same either way. Client-safe.
 */
export function receiptLineInPack<L extends { name: string; qty: number; unitPrice: number; unit?: string; decimals?: number; pack?: { name: string; factor: number; qty: number } | null }>(
  line: L,
): L {
  const pack = line.pack;
  if (!pack || !(pack.factor > 0)) return line;
  return { ...line, name: packLineName(line.name, pack), qty: pack.qty, unitPrice: Math.round(line.unitPrice * pack.factor * 1e6) / 1e6, unit: "", decimals: 0 };
}
