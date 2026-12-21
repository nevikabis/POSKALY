/**
 * BT A shared (D-774; 00-shared "Price floor ও bulk price change"): the price rules, pure (the till, the bulk page's preview
 * and the server use the same).
 *
 * A floor is the least one unit may sell for, after the line's own discount, before a sale-wide discount and tax. A branch's
 * floor wins over the every-branch one there. A bulk change moves a price by a percent or an amount, or sets it, then rounds
 * it (to a step, up, down or to the nearest, and an optional ending such as .99); a price never goes below 0.
 */

export const BELOW_FLOOR_PERMISSION = "pos.below_floor";
export const PRICE_EPSILON = 0.000_05;

export interface FloorLine {
  /** The line's place in the document (its cart or form index), for the message. */
  index: number;
  productId: string;
  name: string;
  qty: number;
  /** One unit's price on the line. */
  unitPrice: number;
  /** The line's own discount, in money, for the whole line. */
  lineDiscount: number;
}

export interface FloorBreach {
  index: number;
  productId: string;
  name: string;
  /** One unit's price after the line's discount. */
  price: number;
  floor: number;
}

/** The net price of one unit of a line (its own discount spread over its quantity). */
export function netUnitPrice(line: Pick<FloorLine, "qty" | "unitPrice" | "lineDiscount">): number {
  const qty = Number(line.qty);
  if (!Number.isFinite(qty) || qty <= 0) return Number(line.unitPrice) || 0;
  return (Number(line.unitPrice) || 0) - (Number(line.lineDiscount) || 0) / qty;
}

/** The lines that sell under their floor (`floors`: product id → floor at the branch). */
export function linesBelowFloor(lines: readonly FloorLine[], floors: ReadonlyMap<string, number>): FloorBreach[] {
  const out: FloorBreach[] = [];
  for (const line of lines) {
    const floor = floors.get(line.productId);
    if (floor === undefined) continue;
    const price = netUnitPrice(line);
    if (price + PRICE_EPSILON < floor) out.push({ index: line.index, productId: line.productId, name: line.name, price: Number(price.toFixed(4)), floor });
  }
  return out;
}

/** One sentence for the refusal and the approval: "Cable 2.5mm at 80 (floor 95); …". */
export function breachMessage(breaches: readonly FloorBreach[]): string {
  const parts = breaches.slice(0, 3).map((each) => `${each.name} at ${each.price} (floor ${each.floor})`);
  const more = breaches.length > 3 ? ` and ${breaches.length - 3} more` : "";
  return `Below the minimum price: ${parts.join("; ")}${more}`;
}

/** Each product's floor at a branch: its branch floor, else its every-branch one. */
export function floorsAt(rows: ReadonlyArray<{ productId: string; locationId: string | null; minPrice: number }>, locationId: string | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) if (row.locationId === null && !out.has(row.productId)) out.set(row.productId, row.minPrice);
  if (locationId) for (const row of rows) if (row.locationId === locationId) out.set(row.productId, row.minPrice);
  return out;
}

export const BULK_MODES = ["percent", "amount", "set"] as const;
export type BulkMode = (typeof BULK_MODES)[number];
export const ROUNDING_DIRECTIONS = ["nearest", "up", "down"] as const;
export type RoundingDirection = (typeof ROUNDING_DIRECTIONS)[number];

export interface BulkChange {
  mode: BulkMode;
  /** A percent (-90 to 1000), an amount added (may be negative) or the price set. */
  value: number;
}

export interface Rounding {
  /** The step a price lands on (0.01, 0.05, 1, 5, 10…); 0 or absent: the currency's cents. */
  step?: number | null;
  direction?: RoundingDirection;
  /** The cents a price ends in after the step (0.99 → 199.99); absent: none. Below the step. */
  ending?: number | null;
}

/** A bulk change's problems by field, empty when it may run. */
export function bulkChangeProblems(change: BulkChange, rounding: Rounding = {}): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  if (!BULK_MODES.includes(change.mode)) add("mode", `One of ${BULK_MODES.join(", ")}`);
  const value = Number(change.value);
  if (!Number.isFinite(value)) add("value", "Enter a number");
  else if (change.mode === "percent" && (value <= -100 || value > 1000)) add("value", "More than -100% and at most 1000%");
  else if (change.mode === "set" && value < 0) add("value", "A price of 0 or more");
  else if (Math.abs(value) > 1_000_000_000) add("value", "At most a billion");
  const step = rounding.step ?? 0;
  if (!Number.isFinite(step) || step < 0 || step > 1_000_000) add("rounding.step", "A step of 0 to a million");
  if (rounding.direction && !ROUNDING_DIRECTIONS.includes(rounding.direction)) add("rounding.direction", `One of ${ROUNDING_DIRECTIONS.join(", ")}`);
  const ending = rounding.ending;
  if (ending !== null && ending !== undefined) {
    if (!Number.isFinite(ending) || ending < 0 || ending >= 1) add("rounding.ending", "Cents from 0 to 0.99");
    else if (step > 0 && step <= ending) add("rounding.ending", "The ending is less than the step");
  }
  return errors;
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Rounds a price to the step in the direction asked, then sets its ending; at least 0; to the cent when no step. */
export function roundPrice(price: number, rounding: Rounding = {}, cents: number = 2): number {
  const step = rounding.step && rounding.step > 0 ? rounding.step : 1 / 10 ** cents;
  const direction = rounding.direction ?? "nearest";
  const units = price / step;
  const whole = direction === "up" ? Math.ceil(units - 1e-9) : direction === "down" ? Math.floor(units + 1e-9) : Math.round(units);
  let out = round4(whole * step);
  const ending = rounding.ending;
  if (ending !== null && ending !== undefined && ending > 0) {
    const base = Math.floor(out + 1e-9);
    out = round4(base + ending);
    if (direction === "down" && out > price + 1e-9) out = round4(base - 1 + ending);
    if (direction === "up" && out + 1e-9 < price) out = round4(base + 1 + ending);
  }
  return Math.max(0, out);
}

/** The new price: the change applied, then rounded. */
export function changedPrice(before: number, change: BulkChange, rounding: Rounding = {}, cents: number = 2): number {
  const value = Number(change.value);
  const raw = change.mode === "set" ? value : change.mode === "amount" ? before + value : before * (1 + value / 100);
  return roundPrice(Math.max(0, raw), rounding, cents);
}
