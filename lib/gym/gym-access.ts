import { hasPermission } from "../access/permissions";
import { canAccessLocation, type LocationScope } from "../access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId } from "../ids";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT G Gym & Club (D-779): the three type-only features (F1, D-751) and what every gym service shares.
 *
 *   gym.members   the member record and papers, plan terms (couple, family, corporate, lifetime), shared holdings, transfers,
 *                 security deposits and plan changes
 *   gym.fitness   body measurements and the progress chart, workout plans, diet plans
 *   gym.club      guest passes, events and their tickets, committees, meetings and votes, membership applications
 *
 * The API's gate (CONTRACT_FEATURES `gym.`, `gym.fitness.`, `gym.club.`) answers 403 MODULE_DISABLED for another type; core's
 * own readers (the sale hook that makes a lifetime or shared holding, the member price of a group's member) ask
 * `tenantHasFeature` the same.
 *
 * Permissions (permissions.config.ts group `gym`): `gym.view` reads all of it; `gym.members` writes member records, terms,
 * groups and transfers; `gym.money` takes and settles deposits and changes plans; `gym.fitness` is the trainer's;
 * `gym.club` runs guests and events and takes applications; `gym.committee` runs committees, votes and decides applications.
 */
export const GYM_MEMBERS = "gym.members";
export const GYM_FITNESS = "gym.fitness";
export const GYM_CLUB = "gym.club";

export const membersOn = (tenantId?: number | null) => tenantHasFeature(GYM_MEMBERS, tenantId);
export const fitnessOn = (tenantId?: number | null) => tenantHasFeature(GYM_FITNESS, tenantId);
export const clubOn = (tenantId?: number | null) => tenantHasFeature(GYM_CLUB, tenantId);
/**
 * BT Wave 2 G2 (D-782): `gym.access`, the gate and attendance (access decisions, check-in and check-out, the entry log, gate
 * devices, overrides, credentials), facilities and lockers, the gym's equipment page and the gym reports.
 */
export const GYM_ACCESS = "gym.access";
export const accessOn = (tenantId?: number | null) => tenantHasFeature(GYM_ACCESS, tenantId);

export const GYM_PERMISSIONS = ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"] as const;
export const READ_GYM = GYM_PERMISSIONS;
export const WRITE_MEMBERS = ["gym.members"] as const;
export const WRITE_MONEY = ["gym.money"] as const;
export const WRITE_FITNESS = ["gym.fitness"] as const;
export const WRITE_CLUB = ["gym.club"] as const;
export const WRITE_COMMITTEE = ["gym.committee"] as const;
/**
 * BT Wave 2 G2 (D-782): `gym.gate` checks members in and out at the desk and reads the entry log and who is in;
 * `gym.override` opens the gate for someone it refused (a reason is written down); `gym.lockers` gives and releases lockers;
 * `gym.facilities` sets up facilities, lockers, gate devices, a plan's access and the gate's settings. Reads take any gym key.
 */
export const GYM_ACCESS_PERMISSIONS = ["gym.gate", "gym.override", "gym.lockers", "gym.facilities"] as const;
export const READ_ACCESS = [...GYM_PERMISSIONS, ...GYM_ACCESS_PERMISSIONS] as const;
export const WRITE_GATE = ["gym.gate", "gym.override"] as const;
export const WRITE_OVERRIDE = ["gym.override"] as const;
export const WRITE_LOCKERS = ["gym.lockers"] as const;
export const WRITE_FACILITIES = ["gym.facilities"] as const;

/** Who is asking: the member's id, name, keys and branches (the inventory viewer's shape). */
export interface GymViewer {
  userId: string;
  name?: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export function requireAny(viewer: GymViewer, keys: readonly string[], message = "You do not have permission to do this"): void {
  if (!keys.some((key) => hasPermission(viewer.permissions, key))) throw new AuthorizationError(message);
}

export function requireBranch(viewer: GymViewer, locationId: string): void {
  if (!canAccessLocation(viewer.scope, locationId)) throw new NotFoundError("Branch");
}

export const actorId = (viewer: GymViewer): string | null => (isValidId(viewer.userId) ? viewer.userId.toLowerCase() : null);

export function idOrNotFound(id: unknown, what = "Record"): string {
  if (typeof id !== "string" || !isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

export function optionalId(id: unknown, field: string, add: (field: string, message: string) => void): string | null {
  if (id === undefined || id === null || id === "") return null;
  if (typeof id !== "string" || !isValidId(id)) {
    add(field, "Not a valid id");
    return null;
  }
  return id.toLowerCase();
}

/** Trimmed, single spaces; '' when not a string. */
export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
/** Trimmed text or null when empty, cut to `max` characters. */
export const textOrNull = (value: unknown, max = 500): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
};

/**
 * Gym & Club fixes (F24): the refusal says what is wrong in plain words (its first problem, "The branch" not "Validation failed:
 * locationId"); the fields stay in `errors` for the form.
 */
export function failIf(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length === 0) return;
  const error = new ValidationError(problems);
  const first = Object.values(problems).flat()[0];
  if (first) error.message = first;
  throw error;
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

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The shop's business day now (its time zone). */
export async function shopToday(at: Date = new Date()): Promise<string> {
  return businessDay(at, resolveTimeZone((await getSettingsLean()).general?.timezone));
}

/** A number within bounds, or null (absent); `add` records a problem when it is given and out of bounds. */
export function numberIn(value: unknown, field: string, bounds: { min: number; max: number }, add: (field: string, message: string) => void): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number) || number < bounds.min || number > bounds.max) {
    add(field, `${bounds.min} to ${bounds.max}`);
    return null;
  }
  return number;
}

export const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
export const round2 = (value: number) => Math.round(value * 100) / 100;
