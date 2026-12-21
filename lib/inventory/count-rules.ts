import { roundQuantity } from "@/lib/inventory/stock-math";

/**
 * The stock count workflow, pure and client-safe:
 *
 *   counting → submitted → approved      (the variance becomes a `count` adjustment)
 *   counting | submitted → cancelled     (nothing moves)
 *
 * When Settings → Inventory does not ask for approval, finishing a count
 * approves it at once (`counting → approved`); when it does, someone with
 * `inventory.approve` decides a submitted count.
 */

export const STOCK_COUNT_STATUSES = ["counting", "submitted", "approved", "cancelled"] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

/** `full`: every item the branch has stock levels for. `partial`: the items added to the sheet. */
export const STOCK_COUNT_SCOPES = ["full", "partial"] as const;
export type StockCountScope = (typeof STOCK_COUNT_SCOPES)[number];

export function isOpenCount(status: StockCountStatus): boolean {
  return status === "counting" || status === "submitted";
}

/** counted − expected; null while the line is not counted. */
export function lineVariance(line: { expected: number; counted: number | null | undefined }): number | null {
  if (line.counted === null || line.counted === undefined) return null;
  return roundQuantity(line.counted - line.expected);
}

export interface CountSummary {
  lines: number;
  countedLines: number;
  /** Lines counted with a different figure than expected. */
  varianceLines: number;
  /** Σ variance over the counted lines (units gained − units missing). */
  netVariance: number;
}

export function summarizeCount(lines: ReadonlyArray<{ expected: number; counted: number | null | undefined }>): CountSummary {
  let countedLines = 0;
  let varianceLines = 0;
  let netVariance = 0;
  for (const line of lines) {
    const variance = lineVariance(line);
    if (variance === null) continue;
    countedLines += 1;
    if (variance !== 0) {
      varianceLines += 1;
      netVariance += variance;
    }
  }
  return { lines: lines.length, countedLines, varianceLines, netVariance: roundQuantity(netVariance) };
}

/** What the approval adjusts: one signed change per counted line that differs. */
export function countAdjustmentLines<T extends { productId: unknown; variantId?: unknown; expected: number; counted: number | null | undefined }>(
  lines: readonly T[],
): Array<{ productId: string; variantId: string | null; qtyChange: number }> {
  return lines.flatMap((line) => {
    const variance = lineVariance(line);
    if (variance === null || variance === 0) return [];
    return [{ productId: String(line.productId), variantId: line.variantId ? String(line.variantId) : null, qtyChange: variance }];
  });
}
