import "server-only";

import { and, count, eq } from "drizzle-orm";
import { ApiError } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { rstTabs, saleDrafts, settings } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { normalizeRestaurantSettings, restaurantSwitchedOn, type RestaurantSettings } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { hasFeature } from "@/lib/business-type";

/**
 * Settings → Restaurant's switch (docs/port-v1.1/PLAN.md §2, A-30): off for a new business and after an upgrade. Off,
 * no tab is opened, changed, moved or paid (`assertRestaurantOn`, 409 `RESTAURANT_OFF`) and the restaurant's sale hook
 * writes nothing: a retail buyer who upgrades sees no change. Tabs already open are kept for when it is on again.
 */

export const RESTAURANT_OFF_MESSAGE = "The restaurant is switched off in Settings → Restaurant";

/** A tab write while the restaurant is switched off. */
export class RestaurantOffError extends ApiError {
  constructor() {
    super(RESTAURANT_OFF_MESSAGE, 409, "RESTAURANT_OFF");
    this.name = "RestaurantOffError";
  }
}

type SettingsLike = { restaurant?: unknown };

/** Whether the restaurant is switched on, from the given settings or the request's read. */
/**
 * The restaurant is on: Settings → Restaurant's switch, and only for a shop whose type has the restaurant vertical (restaurant,
 * cafe, quick service, catering). Locked to the type (owner, 2026-12-07): another type's stored switch counts as off.
 */
export async function restaurantOn(settings?: SettingsLike): Promise<boolean> {
  if (!(await hasFeature("restaurant"))) return false;
  return restaurantSwitchedOn((settings ?? ((await getSettingsLean()) as SettingsLike)).restaurant);
}

/** Refuses (`RestaurantOffError`, 409) while the restaurant is switched off. */
export async function assertRestaurantOn(settings?: SettingsLike): Promise<void> {
  if (!(await restaurantOn(settings))) throw new RestaurantOffError();
}

/** Settings → Restaurant as stored, defaults filled in. */
export async function restaurantSettings(settings?: SettingsLike): Promise<RestaurantSettings> {
  return normalizeRestaurantSettings((settings ?? ((await getSettingsLean()) as SettingsLike)).restaurant);
}

/** O4 (ui-spec 11): the switch turned off while orders are open on the floor. `details.openTabs` says how many. */
export class OpenTabsError extends ApiError {
  constructor(openTabs: number) {
    super(`${openTabs} ${openTabs === 1 ? "order is" : "orders are"} still open. Pay or cancel them in Tables before switching the restaurant off.`, 409, "RESTAURANT_TABS_OPEN");
    this.name = "OpenTabsError";
    this.details = { openTabs };
  }
}

/** The business's open tabs, every branch: what switching the restaurant off would leave unpayable. */
export async function openTabCount(executor: Executor = db): Promise<number> {
  const [row] = await executor
    .select({ n: count() })
    .from(rstTabs)
    .innerJoin(saleDrafts, and(eq(saleDrafts._id, rstTabs.draftId), eq(saleDrafts.status, "open")));
  return Number(row?.n ?? 0);
}

/** Whether a save of Settings → Restaurant takes the switch from on to off. */
export function switchesRestaurantOff(before: unknown, after: unknown): boolean {
  return restaurantSwitchedOn(before) && !restaurantSwitchedOn(after);
}

/**
 * O4 (ui-spec 11, D-72): Settings → Restaurant is refused the switch from on to off while any order is open, so no unpaid
 * order is left that nobody can see or pay.
 *
 * Run inside the save's own transaction, which must read after its lock (READ COMMITTED, lib/pg/transaction.ts): the
 * settings row is locked first, so an order being opened at this moment, which holds that row shared until it commits
 * (`holdRestaurantOn`), is waited for and then counted; an order that starts after this lock waits for the save and then
 * finds the restaurant off. Without the lock an order could commit between the count and the save.
 */
export async function assertNoOpenTabsToSwitchOff(tx: Tx): Promise<void> {
  await tx.select({ id: settings._id }).from(settings).for("update");
  const open = await openTabCount(tx);
  if (open > 0) throw new OpenTabsError(open);
}

/**
 * Inside the transaction that opens an order, before it writes: the restaurant is on, and stays on until this commits.
 * The settings row is read `FOR SHARE`, so a switch-off (which locks it, above) waits for this order and counts it, and
 * an order that waited for a switch-off is run again on what was committed and refused (409 RESTAURANT_OFF). Orders do
 * not wait on each other: the lock is shared.
 */
export async function holdRestaurantOn(tx: Tx): Promise<void> {
  const [row] = await tx.select({ restaurant: settings.restaurant }).from(settings).limit(1).for("share");
  if (!restaurantSwitchedOn(row?.restaurant)) throw new RestaurantOffError();
}
