/**
 * BT W3 Wholesale (D-765; 00-shared "requisition"): a purchase requisition's rules, pure (no database): what a request may
 * hold, what a conversion into a purchase order may take, and the status that follows. Quantities to 6 places.
 *
 *   pending ──approve──▶ approved ──order part──▶ partly_ordered ──order the rest──▶ ordered
 *      │                    │                          (several orders, each taking part of the lines)
 *      ├──reject──▶ rejected
 *      └──cancel──▶ cancelled ◀──cancel── approved (nothing ordered yet)
 *
 * The approver is never the requester (also a CHECK on the table).
 */

export type RequisitionStatus = "pending" | "approved" | "rejected" | "partly_ordered" | "ordered" | "cancelled";

export const MAX_REQUISITION_LINES = 200;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f]{24}$/i;

export const roundQty = (value: number) => Math.round((Number(value) || 0) * 1e6) / 1e6;

export interface RequisitionInput {
  locationId: string;
  neededBy?: string | null;
  reason?: string | null;
  lines: ReadonlyArray<{ productId: string; variantId?: string | null; qty: number; note?: string | null }>;
}

export function requisitionInputProblems(input: RequisitionInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!ID.test(String(input.locationId ?? ""))) add("locationId", "Choose a branch");
  if (input.neededBy && !DAY.test(input.neededBy)) add("neededBy", "Choose a day");
  if (input.reason && input.reason.length > 500) add("reason", "At most 500 characters");
  if (!input.lines?.length) add("lines", "Add at least one line");
  else if (input.lines.length > MAX_REQUISITION_LINES) add("lines", `At most ${MAX_REQUISITION_LINES} lines`);
  const seen = new Set<string>();
  (input.lines ?? []).forEach((line, index) => {
    if (!ID.test(String(line.productId ?? ""))) add(`lines.${index}.productId`, "Choose a product");
    if (line.variantId && !ID.test(line.variantId)) add(`lines.${index}.variantId`, "Choose a variant");
    if (!(Number(line.qty) > 0) || !Number.isFinite(Number(line.qty))) add(`lines.${index}.qty`, "How many, above 0");
    if (line.note && line.note.length > 300) add(`lines.${index}.note`, "At most 300 characters");
    const key = `${String(line.productId).toLowerCase()}:${String(line.variantId ?? "").toLowerCase()}`;
    if (seen.has(key)) add(`lines.${index}.productId`, "This item is already on the request");
    seen.add(key);
  });
  return errors;
}

/** What a line still waits to be ordered. */
export function remainingOf(line: { qty: number; orderedQty: number }): number {
  return Math.max(0, roundQty(line.qty - line.orderedQty));
}

export interface ConversionLine {
  lineId: string;
  qty: number;
}

/**
 * The problems of a conversion against the requisition's lines as they stand: an unknown line, a quantity not above 0 or
 * above what is left, a line named twice. Empty: it may go ahead.
 */
export function conversionProblems(lines: ReadonlyArray<{ _id: string; qty: number; orderedQty: number }>, requested: readonly ConversionLine[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!requested.length) add("lines", "Choose what to order");
  const byId = new Map(lines.map((line) => [line._id, line]));
  const seen = new Set<string>();
  requested.forEach((entry, index) => {
    const line = byId.get(String(entry.lineId).toLowerCase());
    if (!line) return add(`lines.${index}.lineId`, "Not a line of this requisition");
    if (seen.has(line._id)) add(`lines.${index}.lineId`, "This line is named twice");
    seen.add(line._id);
    const qty = roundQty(entry.qty);
    const left = remainingOf(line);
    if (!(qty > 0)) add(`lines.${index}.qty`, "How many, above 0");
    else if (qty > left) add(`lines.${index}.qty`, left > 0 ? `At most ${left} is left to order` : "This line is ordered in full");
  });
  return errors;
}

/** The status once orders took what they took: approved while nothing is ordered, ordered once every line is. */
export function statusAfterOrdering(lines: ReadonlyArray<{ qty: number; orderedQty: number }>): "approved" | "partly_ordered" | "ordered" {
  const ordered = lines.reduce((sum, line) => sum + line.orderedQty, 0);
  if (!(ordered > 0)) return "approved";
  return lines.every((line) => remainingOf(line) === 0) ? "ordered" : "partly_ordered";
}

/** Whether a requisition in this status may be ordered from. */
export function mayOrderFrom(status: RequisitionStatus): boolean {
  return status === "approved" || status === "partly_ordered";
}

/** Why `deciderId` may not approve or reject a request `requesterId` raised (null: they may). */
export function deciderProblem(requesterId: string, deciderId: string | null | undefined, separateApprover = true): string | null {
  if (!deciderId) return "Sign in to decide a requisition";
  return separateApprover && requesterId.toLowerCase() === deciderId.toLowerCase() ? "Someone else approves a requisition you raised" : null;
}

/**
 * Matches the lines of the order made to the conversion's lines: by position when the order kept them all, else by item
 * (the first order line of the same product and variant not yet taken). Null where no line matches.
 */
export function matchOrderLines<T extends { productId: string; variantId: string | null }>(
  wanted: ReadonlyArray<{ productId: string; variantId: string | null }>,
  made: readonly (T & { id: string })[],
): Array<string | null> {
  const same = (a: { productId: string; variantId: string | null }, b: { productId: string; variantId: string | null }) =>
    a.productId.toLowerCase() === b.productId.toLowerCase() && (a.variantId ?? "").toLowerCase() === (b.variantId ?? "").toLowerCase();
  if (made.length === wanted.length && wanted.every((line, index) => same(line, made[index]!))) return made.map((line) => line.id);
  const taken = new Set<string>();
  return wanted.map((line) => {
    const found = made.find((candidate) => !taken.has(candidate.id) && same(line, candidate));
    if (!found) return null;
    taken.add(found.id);
    return found.id;
  });
}
