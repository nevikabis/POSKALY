import { eq, inArray, sql } from "drizzle-orm";
import { categories, locations, rstFloors, rstModifierGroups, rstModifierOptions, rstStationCategories, rstStations, rstTables } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { slugify } from "@/lib/catalog/slug";
import { RESTAURANT_LIMITS, isStationOutput, isTableShape, type StationOutput, type TableShape } from "./restaurant-values";
import { createTableQrToken } from "./table-qr-token";

/**
 * The restaurant part of an install preset (RST4, D-329): what a restaurant, a café or a quick-service
 * shop opens with at its main branch, so its first sign-in lands on a floor it can serve from. Data
 * only, like the rest of a preset (../install/install-preset.ts): floors with their tables, kitchen
 * stations with the preset's categories they make, and modifier groups with their options. Nothing
 * here knows an industry.
 *
 * Options change no price: a preset cannot know the business's currency or prices, so every change
 * is 0 until the business sets it, and no product offers a group until the business says so.
 */

export interface PresetTable {
  name: string;
  seats: number;
  shape?: TableShape;
}

export interface PresetFloor {
  name: string;
  tables: readonly PresetTable[];
}

export interface PresetStation {
  name: string;
  output: StationOutput;
  /** The branch's default station takes every item no station names; the first one is when none says so. */
  isDefault?: boolean;
  /** The preset's categories (by name) whose items come to this station. */
  categories: readonly string[];
  /** rst-t5: what it makes: food (`cooking`, the default), drinks (`bar`) or packing (`packaging`). */
  kind?: "cooking" | "bar" | "packaging";
}

export interface PresetModifierGroup {
  name: string;
  minSelect: number;
  /** Null: no limit. */
  maxSelect: number | null;
  /** The options in order; each changes no price. */
  options: readonly string[];
}

export interface RestaurantPreset {
  floors: readonly PresetFloor[];
  stations: readonly PresetStation[];
  modifierGroups: readonly PresetModifierGroup[];
}

/** Tables drawn four to a row, in grid units, so the floor plan opens tidy. */
const PER_ROW = 4;
const STEP = 4;

/** CG-33 (D-466): what a preset's restaurant part sets up, counted, for the words that offer it. Pure. */
export function restaurantPresetCounts(preset: RestaurantPreset): { floors: number; tables: number; stations: number; modifierGroups: number } {
  return {
    floors: preset.floors.length,
    tables: preset.floors.reduce((sum, floor) => sum + floor.tables.length, 0),
    stations: preset.stations.length,
    modifierGroups: preset.modifierGroups.length,
  };
}

/**
 * CG-33 (D-466): how far the business in scope has set its restaurant up, where a preset writes it: the floors
 * and stations at its default branch (switched off or not) and its modifier groups. A business that gains the
 * vertical after sign-up is offered a preset's restaurant part only while all three are none; `branchId` is
 * null when it has no default branch (nothing can be written then).
 */
export async function restaurantSetUpOf(executor: Executor): Promise<{ branchId: string | null; floors: number; stations: number; modifierGroups: number }> {
  const [branch] = await executor.select({ id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  const [groups] = await executor.select({ n: sql<number>`count(*)::int` }).from(rstModifierGroups);
  if (!branch) return { branchId: null, floors: 0, stations: 0, modifierGroups: groups?.n ?? 0 };
  const [floors] = await executor.select({ n: sql<number>`count(*)::int` }).from(rstFloors).where(eq(rstFloors.locationId, branch.id));
  const [stations] = await executor.select({ n: sql<number>`count(*)::int` }).from(rstStations).where(eq(rstStations.locationId, branch.id));
  return { branchId: branch.id, floors: floors?.n ?? 0, stations: stations?.n ?? 0, modifierGroups: groups?.n ?? 0 };
}

/** What is wrong with a preset's restaurant part, given the preset's category names: an empty list when it applies as written. */
export function restaurantPresetProblems(preset: RestaurantPreset, categoryNames: readonly string[]): string[] {
  const problems: string[] = [];
  const named = (list: readonly { name: string }[], what: string, max: number) => {
    const seen = new Set<string>();
    for (const item of list) {
      const key = item.name.trim().toLowerCase();
      if (!key || item.name.length > max) problems.push(`${what} "${item.name}" needs a name of at most ${max} characters`);
      if (seen.has(key)) problems.push(`${what} "${item.name}" is named twice`);
      seen.add(key);
    }
  };
  named(preset.floors, "floor", RESTAURANT_LIMITS.floorName);
  // A table's label is the branch's own, whatever its floor.
  named(preset.floors.flatMap((floor) => floor.tables), "table", RESTAURANT_LIMITS.tableName);
  for (const table of preset.floors.flatMap((floor) => floor.tables)) {
    const { min, max } = RESTAURANT_LIMITS.seats;
    if (!Number.isInteger(table.seats) || table.seats < min || table.seats > max) problems.push(`table "${table.name}" seats ${table.seats}`);
    if (table.shape !== undefined && !isTableShape(table.shape)) problems.push(`table "${table.name}" has an unknown shape`);
  }
  named(preset.stations, "station", RESTAURANT_LIMITS.stationName);
  if (preset.stations.filter((station) => station.isDefault).length > 1) problems.push("more than one default station");
  const categories = new Set(categoryNames.map((name) => name.toLowerCase()));
  for (const station of preset.stations) {
    // A printing station names its printer, which a preset cannot know.
    if (!isStationOutput(station.output) || station.output !== "screen") problems.push(`station "${station.name}" must show its tickets on a screen`);
    for (const category of station.categories) if (!categories.has(category.toLowerCase())) problems.push(`station "${station.name}" names "${category}", not a category of the preset`);
  }
  named(preset.modifierGroups, "modifier group", RESTAURANT_LIMITS.groupName);
  for (const group of preset.modifierGroups) {
    named(group.options.map((name) => ({ name })), `"${group.name}" option`, RESTAURANT_LIMITS.optionName);
    if (group.options.length === 0) problems.push(`modifier group "${group.name}" has no options`);
    if (!Number.isInteger(group.minSelect) || group.minSelect < 0 || group.minSelect > group.options.length) problems.push(`modifier group "${group.name}" asks for ${group.minSelect}`);
    if (group.maxSelect !== null && (!Number.isInteger(group.maxSelect) || group.maxSelect < Math.max(1, group.minSelect))) problems.push(`modifier group "${group.name}" allows ${group.maxSelect}`);
  }
  return problems;
}

/**
 * Writes the restaurant part at the business's default branch, in the caller's transaction (after
 * `installDefaults`, which makes the branch; without one nothing is written). A branch that already has floors keeps them, one that
 * has stations keeps them, and a modifier group of a name already there is kept: running it twice
 * adds nothing. A station's categories are the business's of those names (none when the sample data
 * brought its own catalogue: the default station then takes every item).
 */
export async function applyRestaurantPreset(preset: RestaurantPreset, executor: Executor): Promise<{ created: number }> {
  const [branch] = await executor.select({ id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  if (!branch) return { created: 0 };
  let created = 0;

  const [anyFloor] = await executor.select({ id: rstFloors._id }).from(rstFloors).where(eq(rstFloors.locationId, branch.id)).limit(1);
  if (!anyFloor) {
    for (const [position, floor] of preset.floors.entries()) {
      const [row] = await executor.insert(rstFloors).values({ locationId: branch.id, name: floor.name, position }).returning({ id: rstFloors._id });
      created += 1;
      if (floor.tables.length === 0) continue;
      await executor.insert(rstTables).values(
        floor.tables.map((table, index) => {
          const shape = table.shape ?? "square";
          return {
            locationId: branch.id,
            floorId: row!.id,
            name: table.name,
            seats: table.seats,
            shape,
            x: 1 + (index % PER_ROW) * STEP,
            y: 1 + Math.floor(index / PER_ROW) * STEP,
            width: shape === "rectangle" ? 3 : 2,
            height: 2,
            position: index,
            // The table's QR code is made here, with the table, never by the database.
            qrToken: createTableQrToken(),
          };
        }),
      );
      created += floor.tables.length;
    }
  }

  const [anyStation] = await executor.select({ id: rstStations._id }).from(rstStations).where(eq(rstStations.locationId, branch.id)).limit(1);
  if (!anyStation && preset.stations.length > 0) {
    const slugs = [...new Set(preset.stations.flatMap((station) => station.categories.map(slugify)))];
    const found = slugs.length ? await executor.select({ id: categories._id, slug: categories.slug }).from(categories).where(inArray(categories.slug, slugs)) : [];
    const categoryOf = new Map(found.map((row) => [row.slug, row.id]));
    const defaultAt = Math.max(0, preset.stations.findIndex((station) => station.isDefault));
    for (const [position, station] of preset.stations.entries()) {
      const [row] = await executor
        .insert(rstStations)
        .values({ locationId: branch.id, name: station.name, output: station.output, kind: station.kind ?? "cooking", isDefault: position === defaultAt, position })
        .returning({ id: rstStations._id });
      created += 1;
      const categoryIds = [...new Set(station.categories.map((name) => categoryOf.get(slugify(name))).filter((id): id is string => Boolean(id)))];
      if (categoryIds.length > 0) await executor.insert(rstStationCategories).values(categoryIds.map((categoryId) => ({ stationId: row!.id, categoryId })));
    }
  }

  for (const [position, group] of preset.modifierGroups.entries()) {
    const [row] = await executor
      .insert(rstModifierGroups)
      .values({ name: group.name, minSelect: group.minSelect, maxSelect: group.maxSelect, position })
      .onConflictDoNothing()
      .returning({ id: rstModifierGroups._id });
    if (!row) continue;
    created += 1;
    await executor.insert(rstModifierOptions).values(group.options.map((name, index) => ({ groupId: row.id, name, priceDelta: 0, position: index })));
  }
  return { created };
}
