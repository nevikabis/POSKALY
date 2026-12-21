/**
 * The height a block's label-and-value rows take (the Sale Summary, the Price Summary): each row is one line of the
 * block's type, two rows stand half the block's gap apart, and the box spends its padding and border first. The
 * renderer draws exactly this (components/invoice-templates/renderer/elements/blocks.tsx), and a block cuts off what
 * its box does not hold, so a restaurant's receipt presets size their Sale Summary by it, and the statement that adds
 * the table's row to a saved receipt when the restaurant is switched on (receipt-table-row.ts) makes the same sum in SQL.
 *
 * Client-safe.
 */
import { blockChromeMm } from "./pagination";
import type { TemplateElement } from "./types";
import { pxToMm } from "./units";

/** The gap between two rows, as a share of the block's `gapMm`. */
export const KEY_VALUE_ROW_GAP = 0.5;

/** The box height `rowCount` one-line rows need, in mm. */
export function keyValueRowsMm(block: Pick<TemplateElement, "style">, rowCount: number): number {
  const rows = Math.max(0, Math.floor(rowCount));
  const lineMm = pxToMm(block.style.fontSizePx * block.style.lineHeight);
  return blockChromeMm(block) + rows * lineMm + Math.max(0, rows - 1) * block.style.gapMm * KEY_VALUE_ROW_GAP;
}
