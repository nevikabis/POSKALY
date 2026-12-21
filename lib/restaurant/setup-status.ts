import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products, rstFloors, rstModifierGroups, rstProductModifierGroups, rstStations, rstTables } from "@/lib/pg/schema";
import type { LocationScope } from "@/lib/access/scope";
import { loadTaxTables } from "@/lib/tax/tax-data";
import { openTabCount } from "./restaurant-switch";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant"; // rst-t3
import { getSettingsLean } from "@/lib/settings/settings-store"; // rst-t3

/**
 * RST13 (RG-08, D-371): Settings → Restaurant's set-up checklist: what a restaurant has ready, within the
 * branches the person works at. Tables on a switched-on floor, switched-on kitchen stations and those that
 * print, switched-on modifier groups and how many of them an item (not archived) offers.
 */
export interface RestaurantSetupStatus {
  tables: number;
  stations: number;
  /** Switched-on stations whose tickets go to a named printer. */
  printerStations: number;
  groups: number;
  /** Switched-on groups at least one item offers. */
  linkedGroups: number;
  /** W5-T1 (O4): orders open on the floor at every branch: switching the restaurant off is refused while there are any. */
  openTabs: number;
  /**
   * Posmic D-817 (the 7 Dec restaurant QA, R9): the shop's default tax group (Settings → Tax) charges VAT (a rate above
   * 0). In Posify VAT is the shop's own setting, so the checklist links to Settings → Tax.
   */
  vatSet?: boolean;
  // --- rst-t3 --- Settings → Restaurant's service charge percent (0: none), for the checklist's service charge step.
  serviceChargePercent?: number;
}

/** Posmic D-817 (R9): whether Settings → Tax's default group charges a rate above 0. */
async function vatIsSet(): Promise<boolean> {
  try {
    const tables = await loadTaxTables();
    const group = tables.storeGroupId ? tables.groups.get(tables.storeGroupId) : undefined;
    return Boolean(group?.components.some((component) => Number(component.rate) > 0 || Number(component.fixed ?? 0) > 0));
  } catch {
    return false;
  }
}

const inBranches = (column: typeof rstTables.locationId | typeof rstStations.locationId, scope: LocationScope): SQL | undefined =>
  scope.locationIds === null ? undefined : scope.locationIds.length ? inArray(column, [...scope.locationIds]) : sql`false`;

export async function readRestaurantSetupStatus(scope: LocationScope): Promise<RestaurantSetupStatus> {
  const count = sql<number>`count(*)::int`;
  // One after another: the request's connection runs one statement at a time.
  const [tables] = await db
    .select({ n: count })
    .from(rstTables)
    .innerJoin(rstFloors, eq(rstFloors._id, rstTables.floorId))
    .where(and(eq(rstTables.isActive, true), eq(rstFloors.isActive, true), inBranches(rstTables.locationId, scope)));
  const [stations] = await db
    .select({ n: count, printing: sql<number>`count(*) filter (where ${rstStations.output} <> 'screen')::int` })
    .from(rstStations)
    .where(and(eq(rstStations.isActive, true), inBranches(rstStations.locationId, scope)));
  const [groups] = await db.select({ n: count }).from(rstModifierGroups).where(eq(rstModifierGroups.isActive, true));
  const [linked] = await db
    .select({ n: sql<number>`count(distinct ${rstProductModifierGroups.groupId})::int` })
    .from(rstProductModifierGroups)
    .innerJoin(rstModifierGroups, eq(rstModifierGroups._id, rstProductModifierGroups.groupId))
    .innerJoin(products, eq(products._id, rstProductModifierGroups.productId))
    .where(and(eq(rstModifierGroups.isActive, true), ne(products.status, "archived")));
  // Business-wide, as the switch is: an order at a branch the person does not work at still blocks it.
  const openTabs = await openTabCount();
  return { tables: tables?.n ?? 0, stations: stations?.n ?? 0, printerStations: stations?.printing ?? 0, groups: groups?.n ?? 0, linkedGroups: linked?.n ?? 0, openTabs, vatSet: await vatIsSet(), serviceChargePercent: normalizeRestaurantSettings((await getSettingsLean()).restaurant).serviceChargePercent };
}
