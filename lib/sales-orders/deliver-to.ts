/**
 * CG3 W3-T9 (G16.3; COM-SC2): a purchase order line may name where it is delivered (`purchase_order_lines.receive_location_id`,
 * a branch or warehouse); a line that names none goes where the order does. Pure and client-safe: the PO form's meta
 * ("Delivers to 3 places") and the receiving step (goods receipts go per place) read the same grouping.
 */

export interface DeliverToLine {
  receiveLocationId?: string | null;
}

/** Where a line is delivered: its own place, else the order's. */
export function placeOfLine(line: DeliverToLine, orderLocationId: string): string {
  return line.receiveLocationId || orderLocationId;
}

/** The distinct places the lines go to, the order's own first. */
export function placesOf(lines: readonly DeliverToLine[], orderLocationId: string): string[] {
  const seen = new Set<string>();
  for (const line of lines) seen.add(placeOfLine(line, orderLocationId));
  const rest = [...seen].filter((id) => id !== orderLocationId).sort();
  return seen.has(orderLocationId) ? [orderLocationId, ...rest] : rest.length ? rest : [orderLocationId];
}

/** The lines grouped by place, in the order `placesOf` gives: receiving makes one goods receipt per group. */
export function groupByPlace<T extends DeliverToLine>(lines: readonly T[], orderLocationId: string): Array<{ locationId: string; lines: T[] }> {
  return placesOf(lines, orderLocationId).map((locationId) => ({ locationId, lines: lines.filter((line) => placeOfLine(line, orderLocationId) === locationId) }));
}

/** "Delivers to 3 places": the count the PO meta shows when it is more than one; null when everything goes to one. */
export function deliversToCount(lines: readonly DeliverToLine[], orderLocationId: string): number | null {
  const count = placesOf(lines, orderLocationId).length;
  return count > 1 ? count : null;
}
