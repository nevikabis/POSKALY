import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { categories, locations, products, rstStationCategories, rstStations } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertLocationAccess, canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { auditCreate, auditUpdate } from "@/lib/audit";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { stationsForItem, type RoutingRules } from "./kitchen-routing";
import { RESTAURANT_LIMITS, isStationOutput, type StationOutput } from "./restaurant-values";
import { uniqueClashOf, type RestaurantActor } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";

/** CG3 W4-T7 (G5.11, OPS-T10): what a station is for. A packaging station shows whole pickup and delivery orders once cooked (the packaging screen, a follow-up). */
export const STATION_KINDS = ["cooking", "bar", "packaging"] as const;
export type StationKind = (typeof STATION_KINDS)[number];
export const isStationKind = (value: unknown): value is StationKind => typeof value === "string" && (STATION_KINDS as readonly string[]).includes(value);

/**
 * A branch's kitchen stations (RST1, D-325): where its items' tickets go ("Kitchen", "Bar"), by the
 * categories each makes; an item no station names goes to the branch's default station. A station
 * shows its tickets on its screen (the kitchen display), prints them on its printer, or both.
 * Switched off, never deleted: a past ticket still names its station.
 */

export interface StationPrinter {
  /** The printer's name as the ordering till's QZ Tray knows it. */
  name: string;
  paperWidth?: 58 | 80;
}

export interface StationView {
  id: string;
  locationId: string;
  name: string;
  output: StationOutput;
  /** CG3 W4-T7 (G5.11, OPS-T10): cooking (the default), bar or packaging (whole pickup and delivery orders, after cooking). */
  kind: StationKind;
  printer: StationPrinter | null;
  isDefault: boolean;
  position: number;
  isActive: boolean;
  categoryIds: string[];
}

export interface KitchenSetup {
  locationId: string;
  stations: StationView[];
  /** CG-47 (D-500): Settings → Restaurant's accept step (new → accepted → preparing). */
  kitchenAccept?: boolean;
  /** POS-032: Settings → Restaurant's "Late after" for the kitchen display (minutes; warm from half). */
  kitchenLateMinutes?: number;
  /** The business's time zone: a kitchen screen reads today's business day by it, not by its own clock's zone. */
  timeZone?: string;
  /** CG3 W4-J2 (W5-T1): the business's courses in serving order (Settings → Restaurant `courses`). */
  courses?: string[];
  /** CG3 W4-J2 (W5-T1): the till may send the first course and hold the later ones (two or more courses). */
  holdLaterCourses?: boolean;
}

type StationRow = typeof rstStations.$inferSelect;

async function withCategories(executor: Executor, rows: readonly StationRow[]): Promise<StationView[]> {
  if (rows.length === 0) return [];
  const links = await executor
    .select({ stationId: rstStationCategories.stationId, categoryId: rstStationCategories.categoryId })
    .from(rstStationCategories)
    .where(inArray(rstStationCategories.stationId, rows.map((row) => row._id)))
    .orderBy(asc(rstStationCategories.categoryId));
  return rows.map((row) => ({
    id: row._id,
    locationId: row.locationId,
    name: row.name,
    output: row.output,
    kind: row.kind ?? "cooking",
    printer: row.printer ?? null,
    isDefault: row.isDefault,
    position: row.position,
    isActive: row.isActive,
    categoryIds: links.filter((link) => link.stationId === row._id).map((link) => link.categoryId),
  }));
}

/** The branch's stations in order with their categories; switched-off ones only when asked. */
export async function readKitchenSetup(locationId: string, scope: LocationScope, options: { includeInactive?: boolean; executor?: Executor } = {}): Promise<KitchenSetup> {
  assertLocationAccess(scope, locationId);
  const executor = options.executor ?? db;
  const rows = await executor
    .select()
    .from(rstStations)
    .where(and(eq(rstStations.locationId, locationId), ...(options.includeInactive ? [] : [eq(rstStations.isActive, true)])))
    .orderBy(asc(rstStations.position), asc(rstStations.name));
  // CG-47 (D-500): whether the kitchen accepts a ticket before starting it (the kitchen display's buttons follow it).
  const settings = await getSettingsLean();
  const restaurant = normalizeRestaurantSettings(settings.restaurant);
  return { locationId, stations: await withCategories(executor, rows), timeZone: resolveTimeZone(settings.general?.timezone), kitchenAccept: restaurant.kitchenAccept, kitchenLateMinutes: restaurant.kitchenLateMinutes, courses: restaurant.courses, holdLaterCourses: restaurant.courses.length > 1 };
}

/**
 * Where each category's items go at the branch: the active stations that name it, else the default
 * station (undefined when the branch has none and no station names the category). RST3's tickets.
 */
export async function stationRouting(locationId: string, executor: Executor = db): Promise<{ byCategory: Map<string, string[]>; fallback: string | null }> {
  const { stations } = await readKitchenSetup(locationId, { locationIds: null, registerIds: null }, { executor });
  const byCategory = new Map<string, string[]>();
  for (const station of stations) {
    for (const categoryId of station.categoryIds) byCategory.set(categoryId, [...(byCategory.get(categoryId) ?? []), station.id]);
  }
  return { byCategory, fallback: stations.find((station) => station.isDefault)?.id ?? null };
}

/**
 * RST9 (RG-02, D-375): where a branch's products go in the kitchen, by the one rule the server and the
 * till share (till-core's kitchen-routing.ts): the branch's switched-on stations read once, the
 * products' categories and kinds read once. `stationsOf` is empty for a product that goes to none.
 *
 * RST10 (RG-05, D-348): the rule also reads Settings → Restaurant: the categories that never go to the
 * kitchen leave an item with no station (a tab's send, `kitchenUnsentCount` and a counter sale all follow),
 * and `counterTickets` says whether a counter sale goes to the kitchen at all (the sale hook reads it).
 */
export interface KitchenRouter {
  stations: StationView[];
  /** What the business decided about the kitchen (Settings → Restaurant). */
  rules: Required<RoutingRules>;
  stationsOf(productId: string): StationView[];
  goesToKitchen(productId: string): boolean;
}

/** A product as the rule reads it: its category and kind. */
export interface RoutingProductFacts {
  categoryId: string | null;
  kind: string | null;
}

/** The router over stations, product facts and rules already read: pure, so the till's rule can be held against it. */
export function kitchenRouterOf(stations: StationView[], facts: ReadonlyMap<string, RoutingProductFacts>, rules: Required<RoutingRules>): KitchenRouter {
  const stationsOf = (productId: string) => stationsForItem(facts.get(productId) ?? { categoryId: null }, stations, rules);
  return { stations, rules, stationsOf, goesToKitchen: (productId) => stationsOf(productId).length > 0 };
}

export async function kitchenRouterAt(locationId: string, productIds: readonly string[], executor: Executor = db): Promise<KitchenRouter> {
  const { stations } = await readKitchenSetup(locationId, { locationIds: null, registerIds: null }, { executor });
  const restaurant = normalizeRestaurantSettings((await getSettingsLean()).restaurant);
  const wanted = [...new Set(productIds.filter(Boolean))];
  const rows = stations.length > 0 && wanted.length > 0
    ? await executor.select({ id: products._id, categoryId: products.categoryId, kind: products.kind }).from(products).where(inArray(products._id, wanted))
    : [];
  const facts = new Map(rows.map((row): [string, RoutingProductFacts] => [row.id, { categoryId: row.categoryId ?? null, kind: row.kind ?? null }]));
  return kitchenRouterOf(stations, facts, { counterTickets: restaurant.counterTickets, noKitchenCategories: restaurant.noKitchenCategories });
}

// ---------------------------------------------------------------------------------------------
// Writes

export interface StationInput {
  name?: string;
  output?: string;
  /** CG3 W4-T7 (G5.11): cooking, bar or packaging. */
  kind?: string;
  printer?: StationPrinter | null;
  isDefault?: boolean;
  position?: number;
  isActive?: boolean;
  categoryIds?: readonly string[];
}

function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ValidationError({ name: ["Give the station a name"] });
  if (name.length > RESTAURANT_LIMITS.stationName) throw new ValidationError({ name: [`The station's name is at most ${RESTAURANT_LIMITS.stationName} characters`] });
  return name;
}

function printerOf(value: StationPrinter | null | undefined): StationPrinter | null {
  if (value === null || value === undefined) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name || name.length > RESTAURANT_LIMITS.printerName) throw new ValidationError({ "printer.name": [`Name the printer (at most ${RESTAURANT_LIMITS.printerName} characters)`] });
  if (value.paperWidth !== undefined && value.paperWidth !== 58 && value.paperWidth !== 80) throw new ValidationError({ "printer.paperWidth": ["Choose 58 or 80 mm paper"] });
  return { name, ...(value.paperWidth ? { paperWidth: value.paperWidth } : {}) };
}

async function setCategories(tx: Tx, stationId: string, categoryIds: readonly string[]): Promise<void> {
  if (categoryIds.length > RESTAURANT_LIMITS.categoriesPerStation) throw new ValidationError({ categoryIds: [`A station makes at most ${RESTAURANT_LIMITS.categoriesPerStation} categories`] });
  const unique = [...new Set(categoryIds)];
  if (unique.length) {
    const found = await tx.select({ id: categories._id }).from(categories).where(inArray(categories._id, unique));
    if (found.length !== unique.length) throw new ValidationError({ categoryIds: ["A category named does not exist"] });
  }
  await tx.delete(rstStationCategories).where(eq(rstStationCategories.stationId, stationId));
  if (unique.length) await tx.insert(rstStationCategories).values(unique.map((categoryId) => ({ stationId, categoryId })));
}

/** One default station per branch: the one made default takes it from the others. */
async function takeDefault(tx: Tx, locationId: string, stationId: string): Promise<void> {
  await tx.update(rstStations).set({ isDefault: false }).where(and(eq(rstStations.locationId, locationId), ne(rstStations._id, stationId), eq(rstStations.isDefault, true)));
}

function refuseClash(error: unknown): never {
  const clash = uniqueClashOf(error);
  if (clash === "rst_stations_location_name_key") throw new ValidationError({ name: ["The branch has a station of this name already"] });
  // Two units made a station the branch's default at once: the one that committed second is told, and nothing of it is kept.
  if (clash === "rst_stations_location_default_key") throw new ConflictError("Another station was just made the default: reload the stations and try again");
  throw error;
}

async function readStation(tx: Executor, id: string): Promise<StationView> {
  const [row] = await tx.select().from(rstStations).where(eq(rstStations._id, id)).limit(1);
  if (!row) throw new NotFoundError("Kitchen station");
  return (await withCategories(tx, [row]))[0]!;
}

export async function createStation(actor: RestaurantActor, input: StationInput & { locationId: string }): Promise<StationView> {
  assertLocationAccess(actor.scope, input.locationId);
  const name = nameOf(input.name);
  const output = input.output === undefined ? "screen" : input.output;
  if (!isStationOutput(output)) throw new ValidationError({ output: ["Choose the screen, the printer or both"] });
  const printer = printerOf(input.printer);
  if (output !== "screen" && !printer) throw new ValidationError({ "printer.name": ["A station that prints names its printer"] });
  const kind = input.kind === undefined ? "cooking" : input.kind;
  if (!isStationKind(kind)) throw new ValidationError({ kind: ["Choose cooking, bar or packaging"] });
  const view = await withTransaction("restaurant.stations.create", async (tx) => {
    const [location] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, input.locationId)).limit(1);
    if (!location) throw new NotFoundError("Branch");
    const [{ count }] = (await tx.select({ count: sql<number>`count(*)::int` }).from(rstStations).where(eq(rstStations.locationId, input.locationId))) as [{ count: number }];
    if (count >= RESTAURANT_LIMITS.stationsPerBranch) throw new ValidationError({ name: [`A branch has at most ${RESTAURANT_LIMITS.stationsPerBranch} stations`] });
    const [{ active }] = (await tx.select({ active: sql<number>`count(*)::int` }).from(rstStations).where(and(eq(rstStations.locationId, input.locationId), eq(rstStations.isActive, true)))) as [{ active: number }];
    // The branch's first station is its default: an item no station names still reaches a kitchen.
    const isDefault = input.isDefault === true || active === 0;
    const [row] = await tx
      .insert(rstStations)
      .values({ locationId: input.locationId, name, output, kind, printer, isDefault: false, position: input.position ?? count, isActive: true })
      .returning();
    if (isDefault) {
      await takeDefault(tx, input.locationId, row!._id);
      await tx.update(rstStations).set({ isDefault: true }).where(eq(rstStations._id, row!._id));
    }
    await setCategories(tx, row!._id, input.categoryIds ?? []);
    return readStation(tx, row!._id);
  }).catch(refuseClash);
  await auditCreate(actor.audit, RESTAURANT_AUDIT.station, view.id, { locationId: view.locationId, name: view.name, output: view.output, categories: view.categoryIds.length }, view.name);
  return view;
}

export async function updateStation(actor: RestaurantActor, id: string, change: StationInput): Promise<StationView> {
  const { before, after } = await withTransaction("restaurant.stations.update", async (tx) => {
    const [row] = await tx.select().from(rstStations).where(eq(rstStations._id, id)).limit(1).for("update");
    // Another branch's station is not named: 404, as if it did not exist.
    if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Kitchen station");
    const before = await readStation(tx, id);
    const output = change.output === undefined ? row.output : change.output;
    if (!isStationOutput(output)) throw new ValidationError({ output: ["Choose the screen, the printer or both"] });
    const printer = change.printer === undefined ? (row.printer ?? null) : printerOf(change.printer);
    if (output !== "screen" && !printer) throw new ValidationError({ "printer.name": ["A station that prints names its printer"] });
    const kind = change.kind === undefined ? (row.kind ?? "cooking") : change.kind;
    if (!isStationKind(kind)) throw new ValidationError({ kind: ["Choose cooking, bar or packaging"] });
    const isActive = change.isActive === undefined ? row.isActive : change.isActive === true;
    const isDefault = change.isDefault === undefined ? row.isDefault : change.isDefault === true;
    if (isDefault && !isActive) throw new ValidationError({ isDefault: ["The default station stays switched on: make another one the default first"] });
    if (row.isDefault && !isDefault) {
      const [other] = await tx.select({ id: rstStations._id }).from(rstStations).where(and(eq(rstStations.locationId, row.locationId), ne(rstStations._id, id), eq(rstStations.isActive, true))).limit(1);
      if (other) throw new ValidationError({ isDefault: ["Make another station the default: the branch keeps one"] });
    }
    if (isDefault && !row.isDefault) await takeDefault(tx, row.locationId, id);
    await tx
      .update(rstStations)
      .set({
        ...(change.name !== undefined ? { name: nameOf(change.name) } : {}),
        output,
        kind,
        printer,
        isDefault,
        isActive,
        ...(change.position !== undefined ? { position: change.position } : {}),
      })
      .where(eq(rstStations._id, id));
    if (change.categoryIds !== undefined) await setCategories(tx, id, change.categoryIds);
    return { before, after: await readStation(tx, id) };
  }).catch(refuseClash);
  const facts = (view: StationView) => ({ name: view.name, output: view.output, printer: view.printer?.name ?? null, isDefault: view.isDefault, isActive: view.isActive, categories: view.categoryIds });
  await auditUpdate(actor.audit, RESTAURANT_AUDIT.station, id, facts(before), facts(after), after.name);
  return after;
}
