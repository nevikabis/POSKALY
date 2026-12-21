import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, rstFloors, rstTables } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertLocationAccess, canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { auditCreate, auditUpdate } from "@/lib/audit";
import { RESTAURANT_LIMITS, isTableShape, type TableShape } from "./restaurant-values";
import { uniqueClashOf, type RestaurantActor } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";
import { sectionsOfBranch, type SectionView } from "./sections";
import { createTableQrToken } from "./table-qr-token";

/**
 * A branch's floor plan (RST1, D-325): its floors and the tables on them, where each sits. Floors
 * and tables are switched off, never deleted, so a past tab still names its table. A table's label
 * is the branch's own whatever the floor ("table 5"), and a table stays on its floor's branch (the
 * database holds it with a three-column key).
 */

export interface TableView {
  id: string;
  floorId: string;
  locationId: string;
  name: string;
  seats: number;
  shape: TableShape;
  x: number;
  y: number;
  width: number;
  height: number;
  /** GU: how far the floor plan turns the table, whole degrees clockwise (0 to 359); 0 upright. */
  rotation: number;
  position: number;
  isActive: boolean;
  /** W7 (F3): two tabs opened here offline wait for a manager's merge. */
  needsMerge: boolean;
  /** RST16 (D-372, RG-18): since when the table waits to be cleared (an instant); null when it does not. */
  needsClearingSince: string | null;
  /** CG-47 (D-500): the section of its floor it is served in; null: none. */
  sectionId: string | null;
}

export interface FloorView {
  id: string;
  locationId: string;
  name: string;
  position: number;
  isActive: boolean;
  tables: TableView[];
  /** CG-47 (D-500): its sections (switched-off ones only on the set-up screen's read). */
  sections: SectionView[];
}

export interface FloorPlan {
  locationId: string;
  floors: FloorView[];
}

type FloorRow = typeof rstFloors.$inferSelect;
type TableRow = typeof rstTables.$inferSelect;

const tableView = (row: TableRow): TableView => ({
  id: row._id,
  floorId: row.floorId,
  locationId: row.locationId,
  name: row.name,
  seats: row.seats,
  shape: row.shape,
  x: row.x,
  y: row.y,
  width: row.width,
  height: row.height,
  rotation: row.rotation,
  position: row.position,
  isActive: row.isActive,
  needsMerge: row.needsMerge,
  needsClearingSince: row.needsClearingSince ? row.needsClearingSince.toISOString() : null,
  sectionId: row.sectionId ?? null,
});

const floorView = (row: FloorRow, tables: readonly TableRow[], sections: readonly SectionView[] = []): FloorView => ({
  id: row._id,
  locationId: row.locationId,
  name: row.name,
  position: row.position,
  isActive: row.isActive,
  tables: tables.filter((table) => table.floorId === row._id).map(tableView),
  sections: sections.filter((section) => section.floorId === row._id),
});

/** The branch's floors in order, each with its tables; switched-off ones only when asked (the set-up screen). */
export async function readFloorPlan(locationId: string, scope: LocationScope, options: { includeInactive?: boolean; executor?: Executor } = {}): Promise<FloorPlan> {
  assertLocationAccess(scope, locationId);
  const executor = options.executor ?? db;
  const active = options.includeInactive ? [] : [eq(rstFloors.isActive, true)];
  const floors = await executor.select().from(rstFloors).where(and(eq(rstFloors.locationId, locationId), ...active)).orderBy(asc(rstFloors.position), asc(rstFloors.name));
  const floorIds = floors.map((floor) => floor._id);
  const tables = floorIds.length
    ? await executor
        .select()
        .from(rstTables)
        .where(and(inArray(rstTables.floorId, floorIds), ...(options.includeInactive ? [] : [eq(rstTables.isActive, true)])))
        .orderBy(asc(rstTables.position), asc(rstTables.name))
    : [];
  // CG-47 (D-500): the floors' sections.
  const sections = floors.length ? await sectionsOfBranch(locationId, { includeInactive: options.includeInactive, executor }) : [];
  return { locationId, floors: floors.map((floor) => floorView(floor, tables, sections)) };
}

// ---------------------------------------------------------------------------------------------
// Checks

function nameOf(value: unknown, max: number, field: string, what: string): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ValidationError({ [field]: [`Give the ${what} a name`] });
  if (name.length > max) throw new ValidationError({ [field]: [`The ${what}'s name is at most ${max} characters`] });
  return name;
}

function wholeIn(value: unknown, min: number, max: number, field: string, message: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ [field]: [message] });
  return value;
}

/** The branch, locked against another unit doing the same until this one ends (it does not block the branch's own rows). */
async function requireLocation(tx: Executor, locationId: string): Promise<void> {
  const [found] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1).for("no key update");
  if (!found) throw new NotFoundError("Branch");
}

async function requireFloor(tx: Executor, id: string, scope: LocationScope, lock = false): Promise<FloorRow> {
  const query = tx.select().from(rstFloors).where(eq(rstFloors._id, id)).limit(1);
  const [floor] = lock ? await query.for("update") : await query;
  // Another branch's floor or table is not named: 404, as if it did not exist (as sections and tabs answer).
  if (!floor || !canAccessLocation(scope, floor.locationId)) throw new NotFoundError("Floor");
  return floor;
}

async function requireTable(tx: Executor, id: string, scope: LocationScope): Promise<TableRow> {
  const [table] = await tx.select().from(rstTables).where(eq(rstTables._id, id)).limit(1).for("update");
  if (!table || !canAccessLocation(scope, table.locationId)) throw new NotFoundError("Table");
  return table;
}

/** A clash on a unique index, said as the field it is about. */
function refuseClash(error: unknown): never {
  const clash = uniqueClashOf(error);
  if (clash === "rst_floors_location_name_key") throw new ValidationError({ name: ["The branch has a floor of this name already"] });
  if (clash === "rst_tables_location_name_key") throw new ValidationError({ name: ["The branch has a table of this name already"] });
  throw error;
}

// ---------------------------------------------------------------------------------------------
// Floors

export interface FloorInput {
  locationId: string;
  name: string;
  position?: number;
}

export async function createFloor(actor: RestaurantActor, input: FloorInput): Promise<FloorView> {
  assertLocationAccess(actor.scope, input.locationId);
  const name = nameOf(input.name, RESTAURANT_LIMITS.floorName, "name", "floor");
  const floor = await withTransaction(
    "restaurant.floors.create",
    async (tx) => {
      // The branch row is locked before the floors are counted, so two creations take turns.
      await requireLocation(tx, input.locationId);
      const [{ count }] = (await tx.select({ count: sql<number>`count(*)::int` }).from(rstFloors).where(eq(rstFloors.locationId, input.locationId))) as [{ count: number }];
      if (count >= RESTAURANT_LIMITS.floorsPerBranch) throw new ValidationError({ name: [`A branch has at most ${RESTAURANT_LIMITS.floorsPerBranch} floors`] });
      const position = input.position ?? count;
      return (await tx.insert(rstFloors).values({ locationId: input.locationId, name, position }).returning())[0]!;
    },
    // After the lock the count must see the floor the other one just committed: a repeatable-read snapshot would not.
    { isolationLevel: "read committed" },
  ).catch(refuseClash);
  await auditCreate(actor.audit, RESTAURANT_AUDIT.floor, floor._id, { locationId: floor.locationId, name: floor.name }, floor.name);
  return floorView(floor, []);
}

export interface FloorChange {
  name?: string;
  position?: number;
  isActive?: boolean;
}

export async function updateFloor(actor: RestaurantActor, id: string, change: FloorChange): Promise<FloorView> {
  const { before, after, tables } = await withTransaction("restaurant.floors.update", async (tx) => {
    const before = await requireFloor(tx, id, actor.scope, true);
    const set: Partial<FloorRow> = {};
    if (change.name !== undefined) set.name = nameOf(change.name, RESTAURANT_LIMITS.floorName, "name", "floor");
    if (change.position !== undefined) set.position = wholeIn(change.position, 0, 10_000, "position", "Choose a place in the list");
    if (change.isActive !== undefined) set.isActive = change.isActive === true;
    const after = Object.keys(set).length ? (await tx.update(rstFloors).set(set).where(eq(rstFloors._id, id)).returning())[0]! : before;
    const tables = await tx.select().from(rstTables).where(eq(rstTables.floorId, id)).orderBy(asc(rstTables.position), asc(rstTables.name));
    return { before, after, tables };
  }).catch(refuseClash);
  await auditUpdate(actor.audit, RESTAURANT_AUDIT.floor, id, { name: before.name, position: before.position, isActive: before.isActive }, { name: after.name, position: after.position, isActive: after.isActive }, after.name);
  return floorView(after, tables);
}

// ---------------------------------------------------------------------------------------------
// Tables

export interface TableInput {
  floorId: string;
  name: string;
  seats?: number;
  shape?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** GU: whole degrees clockwise, 0 to 359; left out, the table stands upright (0). */
  rotation?: number;
  position?: number;
}

interface TablePlace {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** GU: whole degrees clockwise, 0 to 359; left out, a new table stands upright (0) and a saved one keeps its own. */
  rotation?: number;
}

function placeOf(input: TablePlace, base: { x: number; y: number; width: number; height: number }) {
  const { place, size } = RESTAURANT_LIMITS;
  return {
    x: input.x === undefined ? base.x : wholeIn(input.x, 0, place.max, "x", `A table's place is 0 to ${place.max}`),
    y: input.y === undefined ? base.y : wholeIn(input.y, 0, place.max, "y", `A table's place is 0 to ${place.max}`),
    width: input.width === undefined ? base.width : wholeIn(input.width, size.min, size.max, "width", `A table's size is ${size.min} to ${size.max}`),
    height: input.height === undefined ? base.height : wholeIn(input.height, size.min, size.max, "height", `A table's size is ${size.min} to ${size.max}`),
  };
}

/** GU: a table's turn on the floor plan; checked before any transaction opens (the CHECK holds the same range). */
function rotationOf(value: unknown): number {
  const { min, max } = RESTAURANT_LIMITS.rotation;
  return wholeIn(value, min, max, "rotation", `A table turns ${min} to ${max} degrees`);
}

function seatsOf(value: unknown): number {
  const { min, max } = RESTAURANT_LIMITS.seats;
  return wholeIn(value, min, max, "seats", `A table seats ${min} to ${max}`);
}

function shapeOf(value: unknown): TableShape {
  if (!isTableShape(value)) throw new ValidationError({ shape: ["Choose square, round or rectangle"] });
  return value;
}

export async function createTable(actor: RestaurantActor, input: TableInput): Promise<TableView> {
  const name = nameOf(input.name, RESTAURANT_LIMITS.tableName, "name", "table");
  const rotation = input.rotation === undefined ? 0 : rotationOf(input.rotation);
  const table = await withTransaction("restaurant.tables.create", async (tx) => {
    const floor = await requireFloor(tx, input.floorId, actor.scope, true);
    const [{ count }] = (await tx.select({ count: sql<number>`count(*)::int` }).from(rstTables).where(eq(rstTables.floorId, floor._id))) as [{ count: number }];
    if (count >= RESTAURANT_LIMITS.tablesPerFloor) throw new ValidationError({ floorId: [`A floor has at most ${RESTAURANT_LIMITS.tablesPerFloor} tables`] });
    const place = placeOf(input, { x: 0, y: 0, width: 2, height: 2 });
    return (
      await tx
        .insert(rstTables)
        .values({
          floorId: floor._id,
          locationId: floor.locationId,
          name,
          seats: input.seats === undefined ? 4 : seatsOf(input.seats),
          shape: input.shape === undefined ? "square" : shapeOf(input.shape),
          ...place,
          rotation,
          // The table's QR code is made here, with the table (table-qr-token.ts), never by the database.
          qrToken: createTableQrToken(),
          position: input.position === undefined ? count : wholeIn(input.position, 0, 10_000, "position", "Choose a place in the list"),
        })
        .returning()
    )[0]!;
  }).catch(refuseClash);
  await auditCreate(actor.audit, RESTAURANT_AUDIT.floor, table.floorId, { table: table.name, seats: table.seats }, table.name);
  return tableView(table);
}

export interface TableChange extends TablePlace {
  name?: string;
  seats?: number;
  shape?: string;
  position?: number;
  isActive?: boolean;
  /** Another floor of the same branch. */
  floorId?: string;
}

export async function updateTable(actor: RestaurantActor, id: string, change: TableChange): Promise<TableView> {
  const rotation = change.rotation === undefined ? undefined : rotationOf(change.rotation);
  const { before, after } = await withTransaction("restaurant.tables.update", async (tx) => {
    const before = await requireTable(tx, id, actor.scope);
    const set: Partial<TableRow> = { ...placeOf(change, before) };
    if (rotation !== undefined) set.rotation = rotation;
    if (change.name !== undefined) set.name = nameOf(change.name, RESTAURANT_LIMITS.tableName, "name", "table");
    if (change.seats !== undefined) set.seats = seatsOf(change.seats);
    if (change.shape !== undefined) set.shape = shapeOf(change.shape);
    if (change.position !== undefined) set.position = wholeIn(change.position, 0, 10_000, "position", "Choose a place in the list");
    if (change.isActive !== undefined) set.isActive = change.isActive === true;
    if (change.floorId !== undefined && change.floorId !== before.floorId) {
      const floor = await requireFloor(tx, change.floorId, actor.scope);
      if (floor.locationId !== before.locationId) throw new ValidationError({ floorId: ["A table moves to another floor of its own branch"] });
      set.floorId = floor._id;
      // A section is one floor's (rst_tables_section_id_floor_id_fkey): the table leaves it with the floor.
      set.sectionId = null;
    }
    const after = (await tx.update(rstTables).set(set).where(eq(rstTables._id, id)).returning())[0]!;
    return { before, after };
  }).catch(refuseClash);
  const facts = (row: TableRow) => ({ name: row.name, floorId: row.floorId, seats: row.seats, shape: row.shape, isActive: row.isActive });
  await auditUpdate(actor.audit, RESTAURANT_AUDIT.floor, after.floorId, facts(before), facts(after), after.name);
  return tableView(after);
}

export interface TableLayout {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** GU: whole degrees clockwise, 0 to 359; left out (an older client, the Android till), the table keeps its turn. */
  rotation?: number;
}

/** Where the floor's tables sit, saved at once (the floor plan editor's save). Every table named must be on the floor. */
export async function saveFloorLayout(actor: RestaurantActor, floorId: string, layout: readonly TableLayout[]): Promise<FloorView> {
  if (layout.length > RESTAURANT_LIMITS.tablesPerFloor) throw new ValidationError({ tables: [`A floor has at most ${RESTAURANT_LIMITS.tablesPerFloor} tables`] });
  if (new Set(layout.map((entry) => entry.id)).size !== layout.length) throw new ValidationError({ tables: ["A table is named twice"] });
  // GU: a turn is checked before the transaction opens; an entry without one leaves the table's as it is.
  const turns = new Map(layout.flatMap((entry) => (entry.rotation === undefined ? [] : [[entry.id, rotationOf(entry.rotation)] as const])));
  return withTransaction("restaurant.floors.layout", async (tx: Tx) => {
    const floor = await requireFloor(tx, floorId, actor.scope, true);
    const tables = await tx.select().from(rstTables).where(eq(rstTables.floorId, floorId)).for("update");
    const onFloor = new Set(tables.map((table) => table._id));
    const stray = layout.find((entry) => !onFloor.has(entry.id));
    if (stray) throw new ValidationError({ tables: ["A table named is not on this floor"] });
    for (const entry of layout) {
      const turn = turns.get(entry.id);
      await tx
        .update(rstTables)
        .set({ ...placeOf(entry, entry), ...(turn === undefined ? {} : { rotation: turn }) })
        .where(eq(rstTables._id, entry.id));
    }
    const saved = await tx.select().from(rstTables).where(eq(rstTables.floorId, floorId)).orderBy(asc(rstTables.position), asc(rstTables.name));
    return floorView(floor, saved);
  });
}
