import { deviceEntriesProblem, imeiProblem } from "@/lib/inventory/imei";
import { normalizeSerial, serialEntriesProblem } from "@/lib/inventory/serial-rules";

/**
 * BT T1 Electronics (D-769): what the serial, device and warranty screens read and send, and the pure steps between: a
 * receiving line's units as scanned (IMEI 1 and IMEI 2 each), checked as the server will check them; the till's pick.
 */

export const DEVICE_SUBTYPES = ["mobile", "tablet", "laptop", "desktop", "tv", "audio", "camera", "wearable", "appliance", "accessory", "other"] as const;
export type DeviceSubtype = (typeof DEVICE_SUBTYPES)[number];

export interface DeviceProfile {
  productId: string;
  productName: string;
  subtype: DeviceSubtype | null;
  imeiSlots: 0 | 1 | 2;
  trackSerials: boolean;
  /** BT T3 Electronics (D-771): a unit's warranty runs from the sale or from its first activation. */
  warrantyBasis?: "sale" | "activation";
  updatedAt: string | null;
}

/** BT T3 Electronics (D-771): a unit's grade, the activation's sources, the conditions (as the server keeps them). */
export const UNIT_GRADES = ["A", "B", "C"] as const;
export type UnitGrade = (typeof UNIT_GRADES)[number];
export const ACTIVATION_SOURCES = ["store", "customer", "manufacturer", "warranty_claim", "other"] as const;
export type ActivationSource = (typeof ACTIVATION_SOURCES)[number];
export const SCREEN_CONDITIONS = ["perfect", "light_marks", "scratched", "cracked"] as const;
export const BODY_CONDITIONS = ["perfect", "light_marks", "scratched", "dented"] as const;

export interface UnitActivation {
  activatedOn: string;
  source: ActivationSource;
  note: string | null;
  beforeSale: boolean;
  recordedAt: string;
}

export interface UnitGradeView {
  grade: UnitGrade;
  batteryHealth: number | null;
  screen: (typeof SCREEN_CONDITIONS)[number] | null;
  body: (typeof BODY_CONDITIONS)[number] | null;
  boxIncluded: boolean;
  chargerIncluded: boolean;
  note: string | null;
  gradedAt: string;
}

export interface UnitFacts {
  serialId: string;
  activation: UnitActivation | null;
  grade: UnitGradeView | null;
}

/** A unit the till may pick (`GET /api/v1/serials/available`), its price a decimal string on the wire. */
export interface PickableUnit {
  serial: string;
  serial2: string | null;
  grade?: UnitGrade | null;
  batteryHealth?: number | null;
  activated?: boolean;
  gradePrice?: string | number | null;
  /** BT E (D-775): the unit's condition photos (uploaded file ids). */
  photos?: string[];
}

/**
 * The picked units' grade and its price, as the server will price the line: all of one grade with a price → that grade and
 * price; units of two grades (or graded and not) of an item that has grade prices → `mixed` (the cashier picks one grade per
 * line); otherwise nothing (the item's own price).
 */
export function pickedGrade(units: readonly PickableUnit[], picked: readonly string[]): { grade: UnitGrade; price: number } | "mixed" | null {
  const chosen = picked.map((serial) => units.find((unit) => unit.serial === serial)).filter((unit): unit is PickableUnit => Boolean(unit));
  if (chosen.length === 0) return null;
  const priced = units.some((unit) => unit.gradePrice !== null && unit.gradePrice !== undefined);
  const grades = new Set(chosen.map((unit) => unit.grade ?? null));
  if (grades.size > 1) return priced ? "mixed" : null;
  const first = chosen[0]!;
  if (!first.grade || first.gradePrice === null || first.gradePrice === undefined) return null;
  const price = Number(first.gradePrice);
  return Number.isFinite(price) ? { grade: first.grade, price } : null;
}

/**
 * The till's cross-sell strip: the suggestions of the sale's items, the latest-added item's first, each once, none already
 * on the sale, at most `limit` (the till then drops the ones not in stock here when it has read them).
 */
export function crossSellIds(cart: ReadonlyArray<{ productId: string }>, suggestionsOf: (productId: string) => readonly string[] | undefined, limit = 4): string[] {
  const inCart = new Set(cart.map((line) => line.productId));
  const out: string[] = [];
  for (const line of [...cart].reverse()) {
    for (const id of suggestionsOf(line.productId) ?? []) {
      if (inCart.has(id) || out.includes(id)) continue;
      out.push(id);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export interface SerialTraceEvent {
  kind: string;
  refType: string;
  refId: string | null;
  refNumber: string | null;
  receiptDay?: string | null;
  at: string;
  fromLocation: string | null;
  toLocation: string | null;
  note: string | null;
}

export interface SerialUnit {
  id: string;
  serial: string;
  serial2: string | null;
  productId: string;
  name: string;
  status: "in_stock" | "in_transit" | "sold" | "returned_to_supplier" | "written_off" | "faulty";
  location: { id: string; name: string } | null;
  soldAt: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  daysLeft: number | null;
  sale: { id: string; number: string; soldAt: string; customer: { id: string | null; name: string | null; phone: string | null } } | null;
  /** BT T3 Electronics (D-771): its first activation and its grade (absent on an older server). */
  activation?: UnitActivation | null;
  grade?: UnitGradeView | null;
  events: SerialTraceEvent[];
}

export interface WarrantyCard {
  id: string;
  number: string;
  saleId: string;
  saleNumber: string;
  itemName: string;
  qty: number | string;
  serial: string | null;
  serial2: string | null;
  customer: { id: string | null; name: string | null };
  purchaseDay: string;
  warrantyMonths: number;
  /** BT T3 Electronics (D-771): the activation day the warranty runs from; null: the purchase day. */
  warrantyFrom?: string | null;
  expiresOn: string;
  inWarranty: boolean;
  daysLeft: number | null;
  state: "active" | "returned" | "void";
  printCount: number;
}

/** One unit as the receiving line holds it: IMEI 1 (the serial) and IMEI 2 (a dual-SIM phone's), as typed. */
export interface UnitEntry {
  serial: string;
  serial2: string;
}

/** The line's units as the receipt sends them: blanks dropped, a second number only when there is one. */
export function entriesBody(entries: readonly UnitEntry[]): Array<string | { serial: string; serial2: string }> {
  return entries
    .filter((entry) => entry.serial.trim() !== "")
    .map((entry) => (entry.serial2.trim() ? { serial: entry.serial.trim(), serial2: entry.serial2.trim() } : entry.serial.trim()));
}

/** What is wrong with a line's units, as the server will say it (null: nothing). `slots`: the IMEIs one unit carries. */
export function unitEntriesProblem(entries: readonly UnitEntry[], qty: number, slots: number): string | null {
  const filled = entries.filter((entry) => entry.serial.trim() !== "").map((entry) => ({ serial: normalizeSerial(entry.serial), serial2: entry.serial2.trim() ? normalizeSerial(entry.serial2) : null }));
  return serialEntriesProblem(filled, qty) ?? deviceEntriesProblem(filled, slots);
}

/** The one field's own problem, shown under it as it is scanned (an IMEI field only). */
export function imeiFieldProblem(value: string, slots: number): string | null {
  return slots > 0 && value.trim() !== "" ? imeiProblem(value) : null;
}

/** The line's units resized to `qty` (whole units), keeping what was scanned. */
export function resizeEntries(entries: readonly UnitEntry[], qty: number): UnitEntry[] {
  const count = Number.isInteger(qty) && qty > 0 ? Math.min(qty, 1000) : 0;
  return Array.from({ length: count }, (_, index) => entries[index] ?? { serial: "", serial2: "" });
}

/** A typed or scanned serial matched against the branch's units (either IMEI): the unit's primary serial, or null. */
export function matchSerial(available: ReadonlyArray<{ serial: string; serial2: string | null }>, typed: string): string | null {
  const value = normalizeSerial(typed);
  if (!value) return null;
  const unit = available.find((entry) => entry.serial === value || entry.serial2 === value);
  return unit ? unit.serial : null;
}
