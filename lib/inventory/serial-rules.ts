import * as z from "zod";
import { addDays, addMonths } from "@/lib/dates/business-time";

/**
 * The rules of serial-numbered stock (docs/CRM_PLAN.md P34–P37, S2), pure:
 * which products may keep serials, what a serial number looks like, how many a
 * line names, and how long a unit's warranty runs. lib/inventory/serials.ts
 * applies them to the rows; the screens read the same rules.
 *
 * Client-safe: no database, no server-only imports.
 */

/** Longest serial or IMEI kept (`stock_serials.serial` is varchar(80)). */
export const MAX_SERIAL_LENGTH = 80;

/** Most serial numbers one line names: a line is units, and a unit is one serial. */
export const MAX_SERIALS_PER_LINE = 1000;

/**
 * A serial as it is stored and looked up: trimmed, inner spaces and dashes
 * dropped (an IMEI is printed "35 209900 176148 1" or "35-209900-176148-1"),
 * upper-case. "" when nothing is left.
 */
export function normalizeSerial(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/[\s-]+/g, "")
    .toUpperCase();
}

/** One unit coming in: its serial and, for a dual-SIM phone, the second IMEI. */
export interface SerialEntry {
  serial: string;
  serial2?: string | null;
  serialDisplay?: string;
  serial2Display?: string | null;
}

const serialText = z
  .string()
  .trim()
  .min(1, "Type the serial number")
  .max(MAX_SERIAL_LENGTH * 2, "This serial number is too long");

/** A unit coming in: a serial, or a serial with its second IMEI. */
export const SerialEntrySchema = z.union([serialText, z.object({ serial: serialText, serial2: serialText.nullish() })]);
export type SerialEntryInput = z.infer<typeof SerialEntrySchema>;

/** The serials of the units a line brings in (a goods receipt, an adjustment in). */
export const IncomingSerialsSchema = z.array(SerialEntrySchema).max(MAX_SERIALS_PER_LINE).optional();

/** The serials of the units a line takes out or moves (a sale, a transfer, a return): either IMEI of a phone. */
export const SerialListSchema = z.array(serialText).max(MAX_SERIALS_PER_LINE).optional();

/** A line's serials by its item, for a request that names no lines of its own (a transfer's shipping, an adjustment's approval). */
export const ItemSerialsSchema = z
  .array(z.object({ productId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id"), variantId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").nullish(), serials: z.array(serialText).max(MAX_SERIALS_PER_LINE) }))
  .max(500)
  .optional();

/** The entries as stored: normalized, each with its own serial2 or none. */
export function normalizeEntries(entries: ReadonlyArray<SerialEntryInput> | null | undefined): SerialEntry[] {
  return (entries ?? []).map((entry) =>
    typeof entry === "string"
      ? { serial: normalizeSerial(entry), serial2: null, serialDisplay: entry.trim().slice(0, MAX_SERIAL_LENGTH) }
      : {
          serial: normalizeSerial(entry.serial),
          serial2: entry.serial2 ? normalizeSerial(entry.serial2) || null : null,
          serialDisplay: entry.serial.trim().slice(0, MAX_SERIAL_LENGTH),
          serial2Display: entry.serial2?.trim().slice(0, MAX_SERIAL_LENGTH),
        },
  );
}

/**
 * Why these serials cannot stand for `qty` units, or null: a unit is one
 * serial, so a line of 3 names 3 different numbers, and a phone's second IMEI
 * is not another phone's first.
 */
export function serialEntriesProblem(entries: readonly SerialEntry[], qty: number): string | null {
  if (!Number.isInteger(qty) || qty <= 0) return "An item with serial numbers is counted in whole units";
  if (entries.length !== qty) {
    return entries.length === 0 ? `Scan the serial number of each unit (${qty})` : `${qty} units need ${qty} serial numbers, not ${entries.length}`;
  }
  const seen = new Set<string>();
  for (const entry of entries) {
    for (const value of [entry.serial, entry.serial2]) {
      if (value === null || value === undefined) continue;
      if (!value) return "A serial number is empty";
      if (value.length > MAX_SERIAL_LENGTH) return "This serial number is too long";
      if (seen.has(value)) return `Serial ${value} is named twice`;
      seen.add(value);
    }
  }
  return null;
}

/** `serialEntriesProblem` for numbers alone (a sale, a transfer, a return). */
export function serialListProblem(serials: readonly string[], qty: number): string | null {
  return serialEntriesProblem(
    serials.map((serial) => ({ serial })),
    qty,
  );
}

/**
 * Why a product may not keep serials as it stands, as [field, message]
 * pairs: only a stock item counted in whole units keeps them, never one kept
 * by batch, never a combo (P34). `unitDecimals` is its unit's (0 without one).
 */
export function serialProductProblems(product: {
  kind?: unknown;
  trackStock?: unknown;
  trackBatches?: unknown;
  trackSerials?: unknown;
  warrantyMonths?: unknown;
  unitDecimals: number;
}): Array<[string, string]> {
  const problems: Array<[string, string]> = [];
  const months = product.warrantyMonths;
  if (months !== null && months !== undefined && !(Number.isInteger(months) && (months as number) >= 1 && (months as number) <= 600)) {
    problems.push(["warrantyMonths", "Warranty is a whole number of months, 1 to 600"]);
  }
  if (product.trackSerials !== true) return problems;
  if (product.kind !== "stock") problems.push(["trackSerials", "Only a stock item keeps serial numbers"]);
  else if (product.trackStock === false) problems.push(["trackSerials", "Track stock to keep serial numbers"]);
  if (product.trackBatches === true) problems.push(["trackSerials", "An item is kept by batch or by serial number, not both"]);
  if (product.unitDecimals > 0) problems.push(["trackSerials", "An item with serial numbers is counted in whole units: choose a unit without decimals"]);
  return problems;
}

/**
 * The last day of a unit's warranty: `months` after the business day it was
 * sold, the same day of the month (sold 5 Nov, 6 months: 5 May), or that
 * month's last day when it has no such day (31 Aug + 6: 28 or 29 Feb). Null
 * without a warranty.
 */
export function warrantyUntil(soldDay: string, months: number | null | undefined): string | null {
  if (!months || !Number.isInteger(months) || months <= 0) return null;
  const day = Number(soldDay.slice(8, 10));
  const month = addMonths(soldDay.slice(0, 7), months);
  const last = Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8, 10));
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
