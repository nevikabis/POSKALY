import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerNetwork, salesAreas, salesTerritories, users as staff } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit, type AuditContext } from "../../audit";
import { isValidId, newId } from "../../ids";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Territory & area"): territory → area → customer, each with its rep. A rep is
 * an active staff member of this business. A territory or an area is closed, never deleted; an area with customers in
 * it is not closed (move them first). Branch regions stay as they are: these are the sales side's own map.
 */

export interface NetworkActor {
  userId: string | null;
  audit: AuditContext;
}

export interface AreaView {
  id: string;
  territoryId: string;
  name: string;
  repId: string | null;
  repName: string | null;
  status: "active" | "closed";
  customers: number;
}

export interface TerritoryView {
  id: string;
  name: string;
  code: string | null;
  repId: string | null;
  repName: string | null;
  status: "active" | "closed";
  areas: AreaView[];
}

const NAME_MAX = 120;

function cleanName(value: unknown, field = "name"): string {
  const name = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > NAME_MAX) throw new ValidationError({ [field]: [`1 to ${NAME_MAX} characters`] });
  return name;
}

/** A rep id as stored: an active staff member of this business, or null. */
export async function repOrNull(repId: string | null | undefined): Promise<string | null> {
  if (repId === null || repId === undefined || repId === "") return null;
  const id = String(repId).trim();
  const [row] = await db.select({ id: staff.id, status: staff.status }).from(staff).where(eq(staff.id, id)).limit(1);
  if (!row || row.status !== "active") throw new ValidationError({ repId: ["Choose an active staff member"] });
  return String(row.id);
}

/** Every territory with its areas (closed ones too, when asked), names of reps and the customers in each area. */
export async function listTerritories(options: { includeClosed?: boolean } = {}): Promise<{ territories: TerritoryView[] }> {
  const territoryRows = await db
    .select({ id: salesTerritories._id, name: salesTerritories.name, code: salesTerritories.code, repId: salesTerritories.repId, repName: staff.name, status: salesTerritories.status })
    .from(salesTerritories)
    .leftJoin(staff, eq(staff.id, salesTerritories.repId))
    .where(options.includeClosed ? undefined : eq(salesTerritories.status, "active"))
    .orderBy(asc(salesTerritories.name));
  const ids = territoryRows.map((row) => String(row.id));
  const areaRows = ids.length
    ? await db
        .select({ id: salesAreas._id, territoryId: salesAreas.territoryId, name: salesAreas.name, repId: salesAreas.repId, repName: staff.name, status: salesAreas.status })
        .from(salesAreas)
        .leftJoin(staff, eq(staff.id, salesAreas.repId))
        .where(and(inArray(salesAreas.territoryId, ids), options.includeClosed ? undefined : eq(salesAreas.status, "active")))
        .orderBy(asc(salesAreas.name))
    : [];
  const counts = areaRows.length
    ? await db
        .select({ areaId: customerNetwork.areaId, count: sql<number>`count(*)::int` })
        .from(customerNetwork)
        .where(inArray(customerNetwork.areaId, areaRows.map((row) => String(row.id))))
        .groupBy(customerNetwork.areaId)
    : [];
  const countOf = new Map(counts.map((row) => [String(row.areaId), Number(row.count)]));
  return {
    territories: territoryRows.map((row) => ({
      id: String(row.id),
      name: row.name,
      code: row.code ?? null,
      repId: row.repId ?? null,
      repName: row.repName ?? null,
      status: row.status,
      areas: areaRows
        .filter((area) => String(area.territoryId) === String(row.id))
        .map((area) => ({ id: String(area.id), territoryId: String(area.territoryId), name: area.name, repId: area.repId ?? null, repName: area.repName ?? null, status: area.status, customers: countOf.get(String(area.id)) ?? 0 })),
    })),
  };
}

async function territoryRow(id: string) {
  if (!isValidId(id)) throw new NotFoundError("Territory not found");
  const [row] = await db.select().from(salesTerritories).where(eq(salesTerritories._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Territory not found");
  return row;
}

async function areaRow(id: string) {
  if (!isValidId(id)) throw new NotFoundError("Area not found");
  const [row] = await db.select().from(salesAreas).where(eq(salesAreas._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Area not found");
  return row;
}

/** A unique index refused the row (the driver's error, or drizzle's wrapping it as `cause`). */
function uniqueViolation(error: unknown): boolean {
  for (let at = error as { code?: string; cause?: unknown; message?: string } | null, depth = 0; at && depth < 4; at = at.cause as typeof at, depth += 1) {
    if (at.code === "23505" || String(at.message ?? "").includes("duplicate key")) return true;
  }
  return false;
}

export interface TerritoryInput {
  name: string;
  code?: string | null;
  repId?: string | null;
}

/** Adds a territory (a name unique among the open ones). Audited. */
export async function createTerritory(input: TerritoryInput, actor: NetworkActor): Promise<{ id: string }> {
  const name = cleanName(input.name);
  const code = input.code ? String(input.code).trim().slice(0, 30) || null : null;
  const repId = await repOrNull(input.repId);
  const id = newId();
  try {
    await db.insert(salesTerritories).values({ _id: id, name, code, repId });
  } catch (error) {
    if (uniqueViolation(error)) throw new ConflictError("A territory of that name is open already");
    throw error;
  }
  await audit(actor.audit, { action: "CREATE", resource: "customer", resourceId: id, resourceName: name, changes: { summary: `Added the sales territory ${name}`, after: { name, code, repId } } });
  return { id };
}

/** Renames a territory, changes its code or rep, or closes it (an open area in it closes with it). Audited. */
export async function updateTerritory(id: string, input: Partial<TerritoryInput> & { status?: "active" | "closed" }, actor: NetworkActor): Promise<{ id: string }> {
  const before = await territoryRow(id);
  const set: Partial<typeof salesTerritories.$inferInsert> = {};
  if (input.name !== undefined) set.name = cleanName(input.name);
  if (input.code !== undefined) set.code = input.code ? String(input.code).trim().slice(0, 30) || null : null;
  if (input.repId !== undefined) set.repId = await repOrNull(input.repId);
  if (input.status !== undefined) set.status = input.status === "closed" ? "closed" : "active";
  await withTransaction("territory.update", async (tx) => {
    if (set.status === "closed" && before.status === "active") {
      const open = await tx.select({ id: salesAreas._id }).from(salesAreas).where(and(eq(salesAreas.territoryId, before._id), eq(salesAreas.status, "active")));
      if (open.length) {
        const [used] = await tx.select({ count: sql<number>`count(*)::int` }).from(customerNetwork).where(inArray(customerNetwork.areaId, open.map((row) => row.id)));
        if (Number(used?.count ?? 0) > 0) throw new ConflictError("Move this territory's customers to another area first");
        await tx.update(salesAreas).set({ status: "closed" }).where(inArray(salesAreas._id, open.map((row) => row.id)));
      }
    }
    try {
      if (Object.keys(set).length) await tx.update(salesTerritories).set(set).where(eq(salesTerritories._id, before._id));
    } catch (error) {
      if (uniqueViolation(error)) throw new ConflictError("A territory of that name is open already");
      throw error;
    }
    await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before._id, resourceName: set.name ?? before.name, changes: { summary: `Changed the sales territory ${before.name}`, before: { name: before.name, code: before.code, repId: before.repId, status: before.status }, after: set } }, { tx });
  });
  return { id: before._id };
}

export interface AreaInput {
  territoryId: string;
  name: string;
  repId?: string | null;
}

/** Adds an area to an open territory. Audited. */
export async function createArea(input: AreaInput, actor: NetworkActor): Promise<{ id: string }> {
  const territory = await territoryRow(input.territoryId);
  if (territory.status !== "active") throw new ValidationError({ territoryId: ["This territory is closed"] });
  const name = cleanName(input.name);
  const repId = await repOrNull(input.repId);
  const id = newId();
  try {
    await db.insert(salesAreas).values({ _id: id, territoryId: territory._id, name, repId });
  } catch (error) {
    if (uniqueViolation(error)) throw new ConflictError("This territory has an open area of that name already");
    throw error;
  }
  await audit(actor.audit, { action: "CREATE", resource: "customer", resourceId: id, resourceName: name, changes: { summary: `Added the area ${name} to ${territory.name}`, after: { territoryId: territory._id, name, repId } } });
  return { id };
}

/** Renames an area, changes its rep, or closes it (refused while customers are in it). Audited. */
export async function updateArea(id: string, input: { name?: string; repId?: string | null; status?: "active" | "closed" }, actor: NetworkActor): Promise<{ id: string }> {
  const before = await areaRow(id);
  const set: Partial<typeof salesAreas.$inferInsert> = {};
  if (input.name !== undefined) set.name = cleanName(input.name);
  if (input.repId !== undefined) set.repId = await repOrNull(input.repId);
  if (input.status !== undefined) set.status = input.status === "closed" ? "closed" : "active";
  if (set.status === "closed") {
    const [used] = await db.select({ count: sql<number>`count(*)::int` }).from(customerNetwork).where(eq(customerNetwork.areaId, before._id));
    if (Number(used?.count ?? 0) > 0) throw new ConflictError("Move this area's customers to another area first");
  }
  if (set.status === "active" && before.status === "closed") {
    const territory = await territoryRow(before.territoryId);
    if (territory.status !== "active") throw new ValidationError({ status: ["Its territory is closed"] });
  }
  try {
    if (Object.keys(set).length) await db.update(salesAreas).set(set).where(eq(salesAreas._id, before._id));
  } catch (error) {
    if (uniqueViolation(error)) throw new ConflictError("This territory has an open area of that name already");
    throw error;
  }
  await audit(actor.audit, { action: "UPDATE", resource: "customer", resourceId: before._id, resourceName: set.name ?? before.name, changes: { summary: `Changed the area ${before.name}`, before: { name: before.name, repId: before.repId, status: before.status }, after: set } });
  return { id: before._id };
}

/** An open area's id and its territory's (for a customer's place); 400 when it is closed or not found. */
export async function openAreaOf(areaId: string): Promise<{ areaId: string; territoryId: string }> {
  if (!isValidId(areaId)) throw new ValidationError({ areaId: ["Unknown area"] });
  const [row] = await db
    .select({ id: salesAreas._id, territoryId: salesAreas.territoryId, status: salesAreas.status, territoryStatus: salesTerritories.status })
    .from(salesAreas)
    .innerJoin(salesTerritories, eq(salesTerritories._id, salesAreas.territoryId))
    .where(eq(salesAreas._id, areaId.toLowerCase()))
    .limit(1);
  if (!row) throw new ValidationError({ areaId: ["Unknown area"] });
  if (row.status !== "active" || row.territoryStatus !== "active") throw new ValidationError({ areaId: ["This area is closed"] });
  return { areaId: String(row.id), territoryId: String(row.territoryId) };
}
