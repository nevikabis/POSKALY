/**
 * BT Wave 3 Lane H6 (D-790): a day-use stay's pure rules (no database).
 *
 * A day-use stay arrives and leaves the same day (`arrival = departure`, 0 nights), priced at its rate plan's day rate. It holds
 * no room night: the night's own bookings are untouched (a guest leaving that morning and one arriving that evening both
 * keep the room for their nights). It clashes only with a stay sleeping in the room across the day (the same booking holds
 * the night before and the night of the day) and with another day use of the room that day (one active slot per room and day).
 */

export interface DayUseInput {
  locationId?: unknown;
  roomId?: unknown;
  day?: unknown;
  ratePlanId?: unknown;
  bookerCustomerId?: unknown;
  bookerName?: unknown;
  bookerPhone?: unknown;
  adults?: unknown;
  children?: unknown;
  guestId?: unknown;
  note?: unknown;
}

const isHexId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);
const isDayText = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const words = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
const whole = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** The problems of a day-use booking, by field (pure). `today` is the shop's day. */
export function dayUseProblems(input: DayUseInput, today: string): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (!isHexId(input.locationId)) add("locationId", "Pick the branch");
  if (!isHexId(input.roomId)) add("roomId", "Pick the room");
  if (!isHexId(input.ratePlanId)) add("ratePlanId", "Pick the rate plan with a day rate");
  if (!isDayText(input.day)) add("day", "A day as YYYY-MM-DD");
  else if (input.day < today) add("day", "Today or later");
  if (input.bookerCustomerId !== undefined && input.bookerCustomerId !== null && !isHexId(input.bookerCustomerId)) add("bookerCustomerId", "Not a customer");
  if (!isHexId(input.bookerCustomerId) && !words(input.bookerName)) add("bookerName", "Who is booking");
  if (words(input.bookerName).length > 160) add("bookerName", "At most 160 characters");
  if (words(input.bookerPhone).length > 40) add("bookerPhone", "At most 40 characters");
  if (input.adults !== undefined && !whole(input.adults, 1, 20)) add("adults", "1 to 20");
  if (input.children !== undefined && !whole(input.children, 0, 20)) add("children", "0 to 20");
  if (input.guestId !== undefined && input.guestId !== null && !isHexId(input.guestId)) add("guestId", "Not a registered guest");
  if (words(input.note).length > 1000) add("note", "At most 1,000 characters");
  return problems;
}

/**
 * Whether a day use clashes with the room's nights: the booking holding the night before the day and the one holding the
 * night of the day (null: free). Only a stay sleeping in the room across the day (the same booking both nights) clashes. Pure.
 */
export function dayUseClash(nightBefore: string | null, nightOf: string | null): boolean {
  return nightBefore !== null && nightBefore === nightOf;
}

/** The plan's day rate, or why it sells no day use (pure). */
export function dayRateOf(plan: { dayRate: number | null; status: string; roomTypeId: string }, roomTypeId: string): { rate: number } | { problem: string } {
  if (plan.status !== "active") return { problem: "This rate plan is archived" };
  if (plan.roomTypeId !== roomTypeId) return { problem: "A rate plan of the room's type" };
  if (plan.dayRate === null || plan.dayRate === undefined) return { problem: "This rate plan has no day rate" };
  return { rate: Math.round(plan.dayRate * 10000) / 10000 };
}
