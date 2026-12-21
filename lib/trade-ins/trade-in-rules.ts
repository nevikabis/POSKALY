import { TRADE_IN_CONDITIONS, type TradeInCondition } from "@/lib/pg/vocab/inventory/stock-ops-values";
import { normalizeSerial } from "@/lib/inventory/serial-rules";

/** A used unit's grade (as unit_grades holds it); kept here so this file stays client-safe. */
type UnitGrade = "A" | "B" | "C";

/**
 * posify-cloud (CG-44, D-497): the `trade_in` tender's own fields, pure (the
 * till, the back office's sale and the server read them alike).
 *
 * A trade-in is a tender: its amount is what the business allows for the item,
 * and its `meta.tradeIn` names the item (a catalogue product, its variant), how
 * many, its serial number when the product keeps them, and its condition. The
 * item goes into stock at the sale's branch at that value as its cost, through
 * the single stock writer, as the catalogue item the cashier picked: a business
 * keeps second-hand goods as their own product or variant ("Phone X, used"), so
 * a used unit's cost never averages into the new ones' and it carries its own
 * price. The condition is recorded with it, not a dimension of stock.
 */

export { TRADE_IN_CONDITIONS, type TradeInCondition };

export interface TradeInItem {
  productId: string;
  variantId: string | null;
  qty: number;
  serial: string | null;
  serial2?: string | null;
  grade?: UnitGrade | null;
  batteryHealth?: number | null;
  condition: TradeInCondition;
  note: string | null;
}

const ID = /^[0-9a-f]{24}$/i;

/** The tender's `meta.tradeIn`, checked; throws a message the cashier reads. */
export function parseTradeIn(meta: unknown): TradeInItem {
  const raw = meta && typeof meta === "object" ? (meta as Record<string, unknown>).tradeIn : undefined;
  if (!raw || typeof raw !== "object") throw new Error("Choose the item traded in");
  const item = raw as Record<string, unknown>;
  const productId = typeof item.productId === "string" ? item.productId.trim().toLowerCase() : "";
  if (!ID.test(productId)) throw new Error("Choose the item traded in");
  const variantId = typeof item.variantId === "string" && item.variantId.trim() ? item.variantId.trim().toLowerCase() : null;
  if (variantId !== null && !ID.test(variantId)) throw new Error("Unknown variant");
  const qty = item.qty === undefined || item.qty === null ? 1 : Number(item.qty);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error("A trade-in is one item or more");
  const serial = typeof item.serial === "string" && item.serial.trim() ? item.serial.trim() : null;
  const serial2 = typeof item.serial2 === "string" && item.serial2.trim() ? item.serial2.trim() : null;
  const grade = item.grade == null ? null : item.grade as UnitGrade;
  const batteryHealth = item.batteryHealth == null ? null : Number(item.batteryHealth);
  if (grade !== null && !(["A", "B", "C"] as const).includes(grade)) throw new Error("Choose grade A, B or C");
  if (batteryHealth !== null && (!grade || !Number.isInteger(batteryHealth) || batteryHealth < 0 || batteryHealth > 100)) throw new Error("Battery health must be a whole percent from 0 to 100");
  if (serial2 && (!serial || !normalizeSerial(serial2))) throw new Error("Scan the primary serial number first");
  if (serial && !normalizeSerial(serial)) throw new Error("Scan the serial number");
  if ((serial2?.length ?? 0) > 80 || (serial !== null && serial.length > 80)) throw new Error("This serial number is too long");
  if (serial !== null && qty !== 1) throw new Error("A unit with a serial number is traded in one at a time");
  const condition = typeof item.condition === "string" ? (item.condition as TradeInCondition) : "good";
  if (!(TRADE_IN_CONDITIONS as readonly string[]).includes(condition)) throw new Error("Say what condition the item is in");
  const note = typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, 500) : null;
  return { productId, variantId, qty, serial, ...(serial2 ? { serial2 } : {}), ...(grade ? { grade } : {}), ...(batteryHealth !== null ? { batteryHealth } : {}), condition, note };
}

/** The value of one unit: the tender's amount over the units, to the ledger's six places. */
export function tradeInUnitCost(value: number, qty: number): number {
  return Math.round((value / qty) * 1e6) / 1e6;
}

/** The trade-ins of a sale's tenders, summed, against the business's cap (0: no cap). */
export function tradeInCapProblem(tenders: ReadonlyArray<{ kind: string; amount: number }>, cap: number): string | null {
  if (!(cap > 0)) return null;
  const total = tenders.filter((tender) => tender.kind === "trade_in").reduce((sum, tender) => sum + Math.max(0, Number(tender.amount) || 0), 0);
  return total > cap + 1e-9 ? `Trade-ins on one sale come to at most ${cap}` : null;
}
