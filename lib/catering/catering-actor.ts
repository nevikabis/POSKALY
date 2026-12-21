import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { AuditContext } from "@/lib/audit";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { tenantHasFeature, tenantHasModule } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * BT C1 Catering (D-805; docs/business-types/19-catering.md §9.5): who acts on a catering event, and what every catering
 * service shares. The four lanes take this one actor (C2's money, C3's production, C4's logistics).
 *
 * The module `catering` is opt-in (a plan, an administrator or the catering type switches it on). A tenant without a plan keeps
 * every feature (`featureEnabledFor` answers true before it asks the module), so a gate asks the module AND the feature:
 * the API's module gate does both from the contract (`module: "catering"`, CONTRACT_FEATURES `catering.`); a job or a core
 * reader asks `cateringOn` (module, then feature).
 *
 * Permissions (the `catering` group, config/permissions.config.ts):
 *   catering.view              the calendar, events, sessions, menus, packages
 *   catering.manage            make and change events, sessions, guests and menus; quote; confirm; packages; Settings → Catering
 *   catering.confirm_override  confirm without the first advance (with a reason)
 *   catering.payments          C2: advances, pay links, refunds
 *   catering.cancel            cancel an event or a session
 *   catering.close             C2: the final bill
 *   catering.production        C3: the cooking plan, issues and returns
 *   catering.logistics         C4: equipment, vehicles, staff
 *   catering.reports           C4: the reports
 */
export interface CateringActor {
  operator: { id: string; name: string; isOwner: boolean; permissions: readonly string[] };
  /** Null: every branch; otherwise the branches the person works at (another branch's event is 404). */
  scope: { locationIds: readonly string[] | null };
  audit: AuditContext;
}

export const CATERING_MODULE = "catering";
export const CATERING_FEATURES = { events: "catering.events", production: "catering.production", logistics: "catering.logistics" } as const;

export const CATERING_KEYS = {
  view: "catering.view",
  manage: "catering.manage",
  confirmOverride: "catering.confirm_override",
  payments: "catering.payments",
  cancel: "catering.cancel",
  close: "catering.close",
  production: "catering.production",
  logistics: "catering.logistics",
  reports: "catering.reports",
} as const;
export type CateringKey = (typeof CATERING_KEYS)[keyof typeof CATERING_KEYS];

/** Whoever reads the events (every catering key reads them). */
export const CATERING_READERS: readonly CateringKey[] = Object.values(CATERING_KEYS);

/** Whether the tenant (the scope's when not named) has the catering module and the feature on now (jobs, core readers). */
export async function cateringOn(feature: string = CATERING_FEATURES.events, tenantId?: number | null): Promise<boolean> {
  return (await tenantHasModule(CATERING_MODULE, tenantId)) && (await tenantHasFeature(feature, tenantId));
}

/** The actor from a member's or an operator's facts (the API module builds it from its till actor or session). */
export function cateringActorOf(input: { id: string; name?: string | null; email?: string | null; isOwner?: boolean | null; permissions: readonly string[]; locationIds?: readonly string[] | null }, audit: AuditContext): CateringActor {
  const isOwner = input.isOwner === true;
  return {
    operator: { id: input.id, name: input.name?.trim() || input.email || "", isOwner, permissions: input.permissions },
    // As access/scope.ts `scopeOf`: an owner, or a person given no branch in particular, works at every branch.
    scope: { locationIds: isOwner || !input.locationIds || input.locationIds.length === 0 ? null : input.locationIds },
    audit,
  };
}

export function mayCatering(actor: Pick<CateringActor, "operator">, key: CateringKey): boolean {
  return actor.operator.isOwner || hasPermission(actor.operator.permissions, key);
}

/** 403 naming the keys, any one of which would do. */
export function requireCatering(actor: Pick<CateringActor, "operator">, keys: CateringKey | readonly CateringKey[], words = "You do not have permission to do this"): void {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.some((key) => mayCatering(actor, key))) return;
  const refusal = new AuthorizationError(words);
  refusal.details = { permissions: [...list] };
  throw refusal;
}

export function canSeeBranch(actor: Pick<CateringActor, "scope">, locationId: string): boolean {
  return actor.scope.locationIds === null || actor.scope.locationIds.includes(locationId);
}

/** Another branch's event is not there for this person. */
export function requireBranch(actor: Pick<CateringActor, "scope">, locationId: string): void {
  if (!canSeeBranch(actor, locationId)) throw new NotFoundError("Catering event");
}

export function idOrNotFound(id: unknown, what = "Catering event"): string {
  if (typeof id !== "string" || !isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

export const isId = (value: unknown): value is string => typeof value === "string" && isValidId(value);

/** Trimmed, single spaces; '' when not a string. */
export const clean = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
/** Trimmed text cut to `max`, or null when empty. */
export const textOrNull = (value: unknown, max = 1000): string | null => {
  const text = clean(value);
  return text ? text.slice(0, max) : null;
};

export function failIf(problems: Record<string, string[]>): void {
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

export function problemsBag() {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  return { problems, add };
}

export const round4 = (value: number) => Math.round(value * 10000) / 10000;
export const round2 = (value: number) => Math.round(value * 100) / 100;

export const wholeIn = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

export const moneyOk = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000_000 && Math.abs(round4(value) - value) < 1e-9;

export const isDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const isTime = (value: unknown): value is string => typeof value === "string" && /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/.test(value);

/** A day plus some days, as YYYY-MM-DD (calendar arithmetic, no time zone). */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The shop's business day now (its own time zone). */
export async function shopToday(at: Date = new Date()): Promise<string> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return businessDay(at, timeZone);
}
