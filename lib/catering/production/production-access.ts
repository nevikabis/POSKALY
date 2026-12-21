import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, ConflictError, NotFoundError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { tenantHasModule } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";
import { requisitionsOn } from "@/lib/requisitions/requisitions";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { CateringActor } from "../catering-actor";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §৩ C-এর 3, §৯.3): what the production services share.
 *
 * The API's gate holds every `catering.production.*` route to the `catering` module and the `catering.production` feature
 * (CONTRACT_FEATURES, C1). Recipes are the inventory module's (the recipes contract), so without inventory the production
 * pages stay closed and say why (`productionAvailability`), and every service refuses (409) with the same words; the rest
 * of catering goes on.
 *
 * Keys: reading the plan, the prep sheet, the shortages and the runs takes `catering.view` or `catering.production`;
 * making, issuing, returning and voiding a run, and raising a requisition from the shortages, `catering.production`.
 */

export const CATERING_PRODUCTION_KEY = "catering.production";
export const CATERING_VIEW_KEY = "catering.view";
export const PRODUCTION_NEEDS_INVENTORY = "Catering production plans from recipes, which come with the inventory module. Add inventory to the plan to open production planning; the rest of catering works without it.";

/** The audit resource of a production run (docs/business-types/19-catering.md §৯.2). */
export const PRODUCTION_AUDIT_RESOURCE = "cateringProduction";

/** Event statuses whose sessions are cooked for (planned, forecast and issued). */
export const PRODUCTION_EVENT_STATUSES: readonly string[] = ["confirmed", "in_production", "served"];
/** Session statuses a plan reads (a served session still shows on its day). */
export const PRODUCTION_SESSION_STATUSES: readonly string[] = ["planned", "served"];

export interface ProductionAvailability {
  available: boolean;
  reason: string | null;
}

/** Whether production planning is open for the business (the inventory module on its plan). */
export async function productionAvailability(): Promise<ProductionAvailability> {
  const inventory = await tenantHasModule("inventory");
  return inventory ? { available: true, reason: null } : { available: false, reason: PRODUCTION_NEEDS_INVENTORY };
}

export async function assertProductionAvailable(): Promise<void> {
  const { available, reason } = await productionAvailability();
  if (!available) throw new ConflictError(reason ?? PRODUCTION_NEEDS_INVENTORY);
}

export function scopeOfActor(actor: CateringActor): LocationScope {
  return { locationIds: actor.scope.locationIds, registerIds: null };
}

const holds = (actor: CateringActor, key: string) => actor.operator.isOwner || hasPermission(actor.operator.permissions, key);

export function mayPlan(actor: CateringActor): boolean {
  return holds(actor, CATERING_PRODUCTION_KEY);
}

export function assertMayRead(actor: CateringActor): void {
  if (!holds(actor, CATERING_PRODUCTION_KEY) && !holds(actor, CATERING_VIEW_KEY)) throw new AuthorizationError("You cannot see catering production");
}

export function assertMayPlan(actor: CateringActor): void {
  if (!mayPlan(actor)) throw new AuthorizationError("You cannot plan or issue catering production");
}

/** Another branch's record is not found (not forbidden): its existence is not the person's to know. */
export function assertBranch(actor: CateringActor, locationId: string, what: string): void {
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new NotFoundError(what);
}

export function idOrNotFound(id: string, what: string): string {
  if (!isValidId(id)) throw new NotFoundError(what);
  return id.toLowerCase();
}

/** The business's time zone and today in it. */
export async function businessToday(): Promise<{ timeZone: string; today: string }> {
  const settings = (await getSettingsLean()) as { general?: { timezone?: unknown } };
  const timeZone = resolveTimeZone(settings.general?.timezone);
  return { timeZone, today: businessDay(new Date(), timeZone) };
}

export interface ProductionStatus extends ProductionAvailability {
  /** Settings → Inventory "Purchase requisitions" is on: the shortage list shows its one-click button. */
  requisitions: boolean;
  canPlan: boolean;
}

/** What the production pages need first: open or closed (and why), the requisition button, the person's write key. */
export async function productionStatus(actor: CateringActor): Promise<ProductionStatus> {
  assertMayRead(actor);
  const availability = await productionAvailability();
  const requisitions = availability.available ? await requisitionsOn() : false;
  return { ...availability, requisitions, canPlan: availability.available && mayPlan(actor) };
}
