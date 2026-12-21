import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * BT P Auto Parts (D-777): the three type-only features (F1, D-751) and what every auto parts service shares.
 *
 *   autoparts.vehicles   vehicle master, fitment, customer vehicles, odometer, reminders, diagrams, wrong-fit demand
 *   autoparts.cores      core deposits
 *   autoparts.fleets     fleets, their maintenance and cost
 *
 * The API's gate (CONTRACT_FEATURES `autoParts.`, `autoParts.cores.`, `autoParts.fleets.`) answers 403 MODULE_DISABLED for
 * another type; core's own readers (the reminder job, the forfeit sweep, the till snapshot) ask `tenantHasFeature` the same.
 */
export const AUTO_PARTS_VEHICLES = "autoparts.vehicles";
export const AUTO_PARTS_CORES = "autoparts.cores";
export const AUTO_PARTS_FLEETS = "autoparts.fleets";

export const vehiclesOn = () => tenantHasFeature(AUTO_PARTS_VEHICLES);
export const coresOn = () => tenantHasFeature(AUTO_PARTS_CORES);
export const fleetsOn = () => tenantHasFeature(AUTO_PARTS_FLEETS);

/** Who is asking: the member's id, keys and branches (the inventory viewer's shape). */
export interface AutoPartsViewer {
  userId: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export function requireAny(viewer: AutoPartsViewer, keys: readonly string[], message = "You do not have permission to do this"): void {
  if (!keys.some((key) => hasPermission(viewer.permissions, key))) throw new AuthorizationError(message);
}

export function requireBranch(viewer: AutoPartsViewer, locationId: string): void {
  if (!canAccessLocation(viewer.scope, locationId)) throw new NotFoundError("Not found");
}

export function idOrNotFound(id: unknown, what = "Not found"): string {
  if (typeof id !== "string" || !isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

/** Trimmed, single spaces; '' when not a string. */
export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
/** Trimmed text or null when empty, at most `max` characters (longer is refused by the caller's checks). */
export const textOrNull = (value: unknown): string | null => {
  const text = clean(value);
  return text ? text : null;
};

/** A registration or VIN as a key: upper case, letters and digits only (Bangla digits too), so "DHAKA METRO-LA 12-3456" is one vehicle however typed. */
export function identityKey(value: unknown): string {
  return clean(value)
    .toUpperCase()
    .replace(/[০-৯]/g, (digit) => String("০১২৩৪৫৬৭৮৯".indexOf(digit)))
    .replace(/[^\p{L}\p{M}\p{N}]/gu, "")
    .slice(0, 40);
}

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

export const wholeOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) ? value : null);
