import { addDays, isDay } from "@/lib/dates/business-time";

/**
 * A batch's number, as stored and as shown. Client-safe: the receive forms,
 * the receipt print and the reports use it as the ledger does.
 *
 * A batch may be known by its expiry alone (fresh goods often carry no lot
 * number): it is then kept under a number made from the day, `EXP-YYYY-MM-DD`,
 * so units with the same expiry land in the same batch and leave it soonest
 * expiry first like any other. Shown, such a batch is its expiry only.
 *
 * A batch may also carry the day it was made (MFG, `manufactured`). It is only
 * recorded and shown: FEFO and "expired" still go by the expiry. A product
 * with a shelf life (`products.shelfLifeDays`) turns a made day into an expiry
 * when none was typed: made + shelf life.
 */

/** The longest shelf life a product may name, in days (30 years). */
export const MAX_SHELF_LIFE_DAYS = 10_950;

/** The furthest ahead a product's expiry alert may start, in days (10 years). */
export const MAX_EXPIRY_ALERT_DAYS = 3650;

const MAX_BATCH_NUMBER = 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXPIRY_PREFIX = "EXP-";

/** A batch number as stored: trimmed, upper case, inner spaces kept. */
export function normalizeBatchNumber(value: unknown): string {
  return String(value ?? "").trim().toUpperCase().slice(0, MAX_BATCH_NUMBER);
}

/** The number a batch known only by its expiry is kept under. */
export function expiryBatchNumber(expiry: string): string {
  return `${EXPIRY_PREFIX}${expiry}`;
}

/** The typed number, or — none typed — the one made from the expiry; "" when neither. */
export function batchNumberOf(number: unknown, expiry: string | null | undefined): string {
  const typed = normalizeBatchNumber(number);
  if (typed) return typed;
  const day = String(expiry ?? "").trim();
  return DAY.test(day) ? expiryBatchNumber(day) : "";
}

/** A batch with no number of its own, only an expiry. */
export function isExpiryOnlyBatch(number: string, expiry?: string | null): boolean {
  if (!number.startsWith(EXPIRY_PREFIX)) return false;
  const day = number.slice(EXPIRY_PREFIX.length);
  return DAY.test(day) && (expiry == null || expiry === day);
}

/** A batch's number as shown: blank for one known only by its expiry. */
export function shownBatchNumber(number: string, expiry?: string | null): string {
  return isExpiryOnlyBatch(number, expiry) ? "" : number;
}

/** A shelf life a product may keep: a whole number of days, 1 to `MAX_SHELF_LIFE_DAYS`. */
export function isShelfLifeDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SHELF_LIFE_DAYS;
}

/** The expiry a batch made on `manufactured` reaches with this shelf life; "" when either is missing. */
export function expiryFromShelfLife(manufactured: string | null | undefined, shelfLifeDays: number | null | undefined): string {
  const day = String(manufactured ?? "").trim();
  return isDay(day) && isShelfLifeDays(shelfLifeDays) ? addDays(day, shelfLifeDays) : "";
}

/**
 * A batch's two days as they are kept: the typed expiry, else the one the
 * made day and the product's shelf life give; null for a day not known.
 */
export function settleBatchDates(
  input: { expiry?: string | null; manufactured?: string | null },
  shelfLifeDays?: number | null,
): { expiry: string | null; manufactured: string | null } {
  const manufactured = String(input.manufactured ?? "").trim() || null;
  const expiry = String(input.expiry ?? "").trim() || expiryFromShelfLife(manufactured, shelfLifeDays) || null;
  return { expiry, manufactured };
}

/** A batch is still good on its expiry day. Judge a late receipt on its own day. */
export function expiryProblem(expiry: string | null | undefined, receivedOn: string): string | null {
  return isDay(expiry) && isDay(receivedOn) && expiry < receivedOn
    ? `This batch expired on ${expiry}, before it was received: an expired batch is not taken into stock`
    : null;
}

/**
 * A form's batch days after a change: a new made day fills the expiry from
 * the shelf life while the expiry is empty or still the one it filled in
 * (an expiry someone typed is theirs and stays).
 */
export function withShelfLifeExpiry<T extends { expiry: string; manufactured: string }>(
  current: T,
  patch: Partial<Pick<T, "expiry" | "manufactured">>,
  shelfLifeDays: number | null | undefined,
): Partial<Pick<T, "expiry" | "manufactured">> {
  if (patch.manufactured === undefined || patch.expiry !== undefined || !isShelfLifeDays(shelfLifeDays)) return patch;
  const filled = expiryFromShelfLife(current.manufactured, shelfLifeDays);
  if (current.expiry && current.expiry !== filled) return patch;
  return { ...patch, expiry: expiryFromShelfLife(patch.manufactured, shelfLifeDays) };
}

/**
 * What is wrong with a batch's days, or null: a made day after the expiry, or
 * (given `today`) one still to come. Only the order is checked here; the
 * shape of each day is the caller's schema's.
 */
export function batchDatesProblem(dates: { expiry?: string | null; manufactured?: string | null }, today?: string): string | null {
  const issue = batchDatesIssue(dates, today);
  return issue ? BATCH_DATES_MESSAGES[issue] : null;
}

export type BatchDatesIssue = "afterExpiry" | "future";

const BATCH_DATES_MESSAGES: Record<BatchDatesIssue, string> = {
  afterExpiry: "The manufacture date is after the expiry date",
  future: "The manufacture date cannot be in the future",
};

/** `batchDatesProblem` as a code, for a screen that words it in its own language. */
export function batchDatesIssue(dates: { expiry?: string | null; manufactured?: string | null }, today?: string): BatchDatesIssue | null {
  const manufactured = String(dates.manufactured ?? "").trim();
  if (!manufactured) return null;
  const expiry = String(dates.expiry ?? "").trim();
  if (expiry && manufactured > expiry) return "afterExpiry";
  if (today && manufactured > today) return "future";
  return null;
}
