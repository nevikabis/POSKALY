import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstFloors, rstSections, rstTables } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { auditCreate, auditUpdate } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { uniqueClashOf, type RestaurantActor } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";

/**
 * CG-47 (D-500): a floor's sections.
 *
 * A floor's tables are grouped into sections ("Terrace", "Hall A"): a table is in one at most, of its own floor (the
 * database holds it). Sections are switched off, never deleted. Restaurant → Floor plan edits them
 * (`restaurant.manage`); the floor read carries them, so the till and Restaurant → Tables show them.
 *
 * Not in v1.1 (docs/port-v1.1/PLAN.md D2): service periods and the waiter given a section for a period, with HR's
 * roster read beside them. Posmic's `sections.ts` holds those; `rst_section_waiters` is not ported.
 */

export interface SectionView {
  id: string;
  floorId: string;
  locationId: string;
  name: string;
  position: number;
  isActive: boolean;
  tableIds: string[];
}

type SectionRow = typeof rstSections.$inferSelect;

const SECTION_NAME_MAX = 60;
const SECTION_POSITION_MAX = 1000;
const SECTION_TABLES_MAX = 200;

function sectionView(row: SectionRow, tableIds: readonly string[]): SectionView {
  return { id: row._id, floorId: row.floorId, locationId: row.locationId, name: row.name, position: row.position, isActive: row.isActive, tableIds: [...tableIds] };
}

function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ValidationError({ name: ["Give the section a name"] });
  if (name.length > SECTION_NAME_MAX) throw new ValidationError({ name: [`A section's name is at most ${SECTION_NAME_MAX} characters`] });
  return name;
}

function positionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > SECTION_POSITION_MAX) {
    throw new ValidationError({ position: [`A position is 0 to ${SECTION_POSITION_MAX}`] });
  }
  return value;
}

/** A branch's sections (switched-off ones only when asked), by floor and position, with their tables. */
export async function sectionsOfBranch(locationId: string, options: { includeInactive?: boolean; executor?: Executor } = {}): Promise<SectionView[]> {
  const executor = options.executor ?? db;
  const rows = await executor
    .select()
    .from(rstSections)
    .where(and(eq(rstSections.locationId, locationId), options.includeInactive ? undefined : eq(rstSections.isActive, true)))
    .orderBy(asc(rstSections.position), asc(rstSections.name));
  if (rows.length === 0) return [];
  const tables = await executor
    .select({ id: rstTables._id, sectionId: rstTables.sectionId })
    .from(rstTables)
    .where(inArray(rstTables.sectionId, rows.map((row) => row._id)))
    .orderBy(asc(rstTables.position), asc(rstTables.name));
  return rows.map((row) => sectionView(row, tables.filter((table) => table.sectionId === row._id).map((table) => table.id)));
}

/** The section a table is served in now (a switched-off section is none); null without a table. */
export async function sectionOfTable(executor: Executor, tableId: string | null): Promise<string | null> {
  if (!tableId || !isValidId(tableId)) return null;
  const [row] = await executor
    .select({ id: rstSections._id })
    .from(rstTables)
    .innerJoin(rstSections, eq(rstSections._id, rstTables.sectionId))
    .where(and(eq(rstTables._id, tableId), eq(rstSections.isActive, true)))
    .limit(1);
  return row?.id ?? null;
}

async function requireSection(executor: Executor, id: string, scope: LocationScope): Promise<SectionRow> {
  const [row] = isValidId(id) ? await executor.select().from(rstSections).where(eq(rstSections._id, id)).limit(1).for("update") : [];
  if (!row || !canAccessLocation(scope, row.locationId)) throw new NotFoundError("Section");
  return row;
}

export interface SectionInput {
  floorId?: unknown;
  name?: unknown;
  position?: unknown;
}

function refuseClash(error: unknown): never {
  if (uniqueClashOf(error) === "rst_sections_floor_name_key") throw new ValidationError({ name: ["This floor already has a section of that name"] });
  throw error;
}

/** A new section on a floor (`restaurant.manage`, the route's), audited as the floor's. */
export async function createSection(actor: RestaurantActor, input: SectionInput): Promise<SectionView> {
  const floorId = String(input.floorId ?? "").trim().toLowerCase();
  const [floor] = isValidId(floorId) ? await db.select().from(rstFloors).where(eq(rstFloors._id, floorId)).limit(1) : [];
  if (!floor || !canAccessLocation(actor.scope, floor.locationId)) throw new NotFoundError("Floor");
  const name = nameOf(input.name);
  const position = input.position === undefined ? 0 : positionOf(input.position);
  const [row] = await db.insert(rstSections).values({ locationId: floor.locationId, floorId: floor._id, name, position }).returning().catch(refuseClash);
  await auditCreate(actor.audit, RESTAURANT_AUDIT.floor, floor._id, { section: name }, name);
  return sectionView(row!, []);
}

export interface SectionChange {
  name?: unknown;
  position?: unknown;
  isActive?: unknown;
  /** The section's tables, all of them, on its floor (a table taken from another section leaves it). */
  tableIds?: unknown;
}

/** Renames, moves, switches off or on, or gives a section its tables. */
export async function updateSection(actor: RestaurantActor, id: string, change: SectionChange): Promise<SectionView> {
  const { before, after, tables } = await withTransaction("restaurant.section.update", async (tx) => {
    const before = await requireSection(tx, String(id ?? "").toLowerCase(), actor.scope);
    const set: Partial<typeof rstSections.$inferInsert> = {};
    if (change.name !== undefined) set.name = nameOf(change.name);
    if (change.position !== undefined) set.position = positionOf(change.position);
    if (change.isActive !== undefined) {
      if (typeof change.isActive !== "boolean") throw new ValidationError({ isActive: ["Send true or false"] });
      set.isActive = change.isActive;
    }
    const after = Object.keys(set).length > 0 ? (await tx.update(rstSections).set(set).where(eq(rstSections._id, before._id)).returning())[0]! : before;
    let tables: string[] | null = null;
    if (change.tableIds !== undefined) {
      if (!Array.isArray(change.tableIds) || change.tableIds.length > SECTION_TABLES_MAX) throw new ValidationError({ tableIds: ["Choose the section's tables"] });
      const asked = [...new Set(change.tableIds.map((value) => String(value ?? "").trim().toLowerCase()))];
      if (!asked.every(isValidId)) throw new ValidationError({ tableIds: ["Choose the section's tables"] });
      const found = asked.length > 0 ? await tx.select({ id: rstTables._id }).from(rstTables).where(and(inArray(rstTables._id, asked), eq(rstTables.floorId, before.floorId))) : [];
      if (found.length !== asked.length) throw new ValidationError({ tableIds: ["A section's tables are on its own floor"] });
      await tx.update(rstTables).set({ sectionId: null }).where(and(eq(rstTables.sectionId, before._id), asked.length > 0 ? notInArray(rstTables._id, asked) : undefined));
      if (asked.length > 0) await tx.update(rstTables).set({ sectionId: before._id }).where(inArray(rstTables._id, asked));
      tables = asked;
    }
    return { before, after, tables };
  }).catch(refuseClash);
  await auditUpdate(
    actor.audit,
    RESTAURANT_AUDIT.floor,
    before.floorId,
    { section: before.name, position: before.position, isActive: before.isActive },
    { section: after.name, position: after.position, isActive: after.isActive, ...(tables ? { tables: tables.length } : {}) },
    after.name,
  );
  return (await sectionsOfBranch(after.locationId, { includeInactive: true })).find((section) => section.id === after._id)!;
}
