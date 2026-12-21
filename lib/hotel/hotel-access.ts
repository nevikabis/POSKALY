import { hasPermission } from "../access/permissions";
import { canAccessLocation, type LocationScope } from "../access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { tenantHasFeature } from "@/lib/port-shims/features";
import { isValidId } from "../ids";
import { currencyPriceScale, quantizeToCurrency } from "../intl/money";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT H1 Hotel (D-781): the type-only feature (F1, D-751) and what every hotel service shares.
 *
 *   hotel.pms   rooms and room types, room status, reservations by the night, availability and the room calendar, the
 *               guest register and stay history, rate plans, meal plans and dated prices
 *
 * The API's gate (CONTRACT_FEATURES `hotel.`) answers 403 MODULE_DISABLED for another type; core's own readers (wave 2's
 * jobs and reports) ask `hotelOn` the same.
 *
 * Permissions (the `hotel` group, config/permissions.config.ts):
 *   hotel.view           the calendar, availability, reservations, rooms, rates and guests (identity numbers masked)
 *   hotel.reserve        make, change, confirm, cancel and mark no-show; register guests; a room's occupancy and cleaning
 *   hotel.guest_ids      see and write a guest's NID/passport number and ID image
 *   hotel.rate_override  type a room's nightly rate instead of the plan's
 *   hotel.setup          room types, rooms, out of order, rate plans and prices, the hotel settings
 */
export const HOTEL_PMS = "hotel.pms";

export const HOTEL_KEYS = {
  view: "hotel.view",
  reserve: "hotel.reserve",
  guestIds: "hotel.guest_ids",
  rateOverride: "hotel.rate_override",
  setup: "hotel.setup",
} as const;
export type HotelKey = (typeof HOTEL_KEYS)[keyof typeof HOTEL_KEYS];

/** Whoever reads the hotel's pages. */
export const HOTEL_READERS: readonly HotelKey[] = [HOTEL_KEYS.view, HOTEL_KEYS.reserve, HOTEL_KEYS.setup];

export const hotelOn = (tenantId?: number | null) => tenantHasFeature(HOTEL_PMS, tenantId);

/** Who is asking: the member's id, keys and branches (the inventory viewer's shape). */
export interface HotelViewer {
  userId: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export function mayHotel(viewer: Pick<HotelViewer, "permissions">, key: HotelKey): boolean {
  return hasPermission(viewer.permissions, key);
}

/** 403 naming the keys, any one of which would do. */
export function requireHotel(viewer: Pick<HotelViewer, "permissions">, keys: HotelKey | readonly HotelKey[], words = "You do not have permission to do this"): void {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.some((key) => hasPermission(viewer.permissions, key))) return;
  const refusal = new AuthorizationError(words);
  refusal.details = { permissions: [...list] };
  throw refusal;
}

/** Another branch's room or booking is not there for this member. */
export function requireBranch(viewer: HotelViewer, locationId: string): void {
  if (!canAccessLocation(viewer.scope, locationId)) throw new NotFoundError("Not found");
}

export function idOrNotFound(id: unknown, what = "Not found"): string {
  if (typeof id !== "string" || !isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

export const isId = (value: unknown): value is string => typeof value === "string" && isValidId(value);

/** Trimmed, single spaces; '' when not a string. */
export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
/** Trimmed text or null when empty. */
export const textOrNull = (value: unknown): string | null => {
  const text = clean(value);
  return text ? text : null;
};

export function failIf(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

export function problemsBag() {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  return { problems, add };
}

export const isDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** A day plus some days, as YYYY-MM-DD (calendar arithmetic, no time zone). */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  return date.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The shop's business day now (its time zone). */
export async function shopToday(at: Date = new Date()): Promise<string> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return businessDay(at, timeZone);
}

export const round4 = (value: number) => Math.round(value * 10000) / 10000;

export const wholeIn = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export const moneyOk = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000 && Math.abs(round4(value) - value) < 1e-9;

/** The shop's currency, as its sales use it. */
export const shopCurrency = async (): Promise<string> => (await getSettingsLean()).general?.defaultCurrency || "USD";

/**
 * POS-161: refuses money typed at the desk that the currency cannot hold (1000.505 birr), by field: the final bill is worked out
 * in the currency's own steps, so such an amount could never be settled.
 */
export async function requireCurrencyAmounts(amounts: Readonly<Record<string, number | null | undefined>>): Promise<void> {
  const currency = await shopCurrency();
  const places = currencyPriceScale(currency);
  const problems = Object.fromEntries(
    Object.entries(amounts)
      .filter(([, amount]) => typeof amount === "number" && Math.abs(quantizeToCurrency(amount, currency) - amount) >= 0.00005)
      .map(([field]) => [field, [places === 0 ? "A whole amount, without decimals" : `At most ${places} decimals`]]),
  );
  if (Object.keys(problems).length) throw new ValidationError(problems);
}

/** A list of short words (amenities), trimmed, without repeats, at most `max` of at most 60 characters. */
export function wordList(value: unknown, max = 40): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    const word = clean(entry).slice(0, 60);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
    if (out.length >= max) break;
  }
  return out;
}

/** Image addresses: https or a stored file's path, at most 10, in the order sent (the first is the cover). */
export function imageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => clean(entry))
    // POS-146: this machine's own http address too (a development bucket on loopback); a page's content rules decide what loads.
    .filter((entry) => entry.length > 0 && entry.length <= 500 && (/^https:\/\//i.test(entry) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(entry) || entry.startsWith("/")))
    .slice(0, 10);
}

/** POS-146: what a room shows: its own pictures first, then its type's, each once. */
export const shownPictures = (own: readonly string[] | null | undefined, type: readonly string[] | null | undefined): string[] => [...new Set([...(own ?? []), ...(type ?? [])])];
