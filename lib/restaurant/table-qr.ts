import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, rstFloors, rstTables } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { NotFoundError } from "@/lib/api/errors";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { appBaseUrl } from "@/lib/app-url";
import { audit } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import type { RestaurantActor } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";
import { createTableQrToken, isTableQrToken } from "./table-qr-token";

/**
 * CG-34 (D-468): a table's QR code (restaurant/table-qr-token.ts): the table a guest's code opens, the printable codes
 * of a branch's floors (Restaurant → Tables and Floor plan), and a code replaced. A code opens its table only while the
 * table, its floor and its branch are switched on; replaced, the old one opens nothing at once.
 */

/** The table a guest's code opened, with what the guest's page names. */
export interface QrTable {
  id: string;
  name: string;
  floorId: string;
  locationId: string;
  branchName: string;
}

/** The guest's page of a code: `/t/{token}` at the web app's origin (the proxy picks the language). */
export function tableQrUrl(token: string): string {
  return `${appBaseUrl()}/t/${token}`;
}

/**
 * The table a code opens, or null: not a code, a replaced code, or a table, floor or branch switched off. All alike to
 * the caller.
 */
export async function tableOfQrToken(token: unknown, executor: Executor = db): Promise<QrTable | null> {
  if (!isTableQrToken(token)) return null;
  const [row] = await executor
    .select({
      id: rstTables._id,
      name: rstTables.name,
      floorId: rstTables.floorId,
      locationId: rstTables.locationId,
      tableActive: rstTables.isActive,
      floorActive: rstFloors.isActive,
      branchName: locations.name,
      branchActive: locations.isActive,
    })
    .from(rstTables)
    .innerJoin(rstFloors, eq(rstFloors._id, rstTables.floorId))
    .innerJoin(locations, eq(locations._id, rstTables.locationId))
    .where(eq(rstTables.qrToken, token))
    .limit(1);
  if (!row || !row.tableActive || !row.floorActive || row.branchActive === false) return null;
  return { id: row.id, name: row.name, floorId: row.floorId, locationId: row.locationId, branchName: row.branchName };
}

export interface TableQrCodeView {
  id: string;
  name: string;
  seats: number;
  /** The guest's page; null while the table has no code (rotating gives it one). */
  url: string | null;
  /** When the code was last replaced; null since the table was made. */
  rotatedAt: Date | null;
}

export interface TableQrCodesView {
  branch: { id: string; name: string };
  floors: Array<{ id: string; name: string; tables: TableQrCodeView[] }>;
}

/**
 * The codes of a branch's switched-on tables, floor by floor (one floor, or one table, when asked): a sheet to print.
 * The branch is the person's to see; another branch's table is not named (404).
 */
export async function readTableQrCodes(scope: LocationScope, query: { locationId: string; floorId?: string | null; tableId?: string | null }): Promise<TableQrCodesView> {
  const locationId = String(query.locationId ?? "").toLowerCase();
  if (!isValidId(locationId)) throw new NotFoundError("Branch");
  assertLocationAccess(scope, locationId);
  const [branch] = await db.select({ id: locations._id, name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch) throw new NotFoundError("Branch");
  const floorId = query.floorId ? String(query.floorId).toLowerCase() : null;
  const tableId = query.tableId ? String(query.tableId).toLowerCase() : null;
  const floors = await db
    .select({ id: rstFloors._id, name: rstFloors.name })
    .from(rstFloors)
    .where(and(eq(rstFloors.locationId, locationId), eq(rstFloors.isActive, true), floorId ? eq(rstFloors._id, floorId) : undefined))
    .orderBy(asc(rstFloors.position), asc(rstFloors.name));
  const tables = floors.length
    ? await db
        .select({ id: rstTables._id, floorId: rstTables.floorId, name: rstTables.name, seats: rstTables.seats, token: rstTables.qrToken, rotatedAt: rstTables.qrRotatedAt })
        .from(rstTables)
        .where(and(inArray(rstTables.floorId, floors.map((floor) => floor.id)), eq(rstTables.isActive, true), tableId ? eq(rstTables._id, tableId) : undefined))
        .orderBy(asc(rstTables.position), asc(rstTables.name))
    : [];
  if ((floorId && floors.length === 0) || (tableId && tables.length === 0)) throw new NotFoundError(tableId ? "Table" : "Floor");
  return {
    branch: { id: branch.id, name: branch.name },
    floors: floors
      .map((floor) => ({
        id: floor.id,
        name: floor.name,
        tables: tables
          .filter((table) => table.floorId === floor.id)
          .map((table) => ({ id: table.id, name: table.name, seats: table.seats, url: table.token ? tableQrUrl(table.token) : null, rotatedAt: table.rotatedAt ?? null })),
      }))
      .filter((floor) => !tableId || floor.tables.length > 0),
  };
}

/**
 * A table's code replaced (its first, for a table without one): the old code opens nothing from now on, and the sheet
 * must be printed again. The Activity log names the table, never a code.
 */
export async function rotateTableQrCode(actor: RestaurantActor, tableId: string, options: { now?: Date } = {}): Promise<TableQrCodeView> {
  const id = String(tableId ?? "").toLowerCase();
  if (!isValidId(id)) throw new NotFoundError("Table");
  const now = options.now ?? new Date();
  const { table, changed, made } = await withTransaction("restaurant.tables.qr", async (tx) => {
    const [table] = await tx.select().from(rstTables).where(eq(rstTables._id, id)).limit(1).for("update");
    if (!table) throw new NotFoundError("Table");
    assertLocationAccess(actor.scope, table.locationId);
    const [changed] = await tx.update(rstTables).set({ qrToken: createTableQrToken(), qrRotatedAt: now }).where(eq(rstTables._id, id)).returning();
    return { table, changed: changed!, made: table.qrToken === null };
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: RESTAURANT_AUDIT.floor,
    resourceId: table.floorId,
    resourceName: table.name,
    changes: { fields: ["qrCode"], summary: `${table.name}'s QR code was replaced: the old code no longer opens its menu` },
    metadata: { tableId: table._id, qrCode: made ? "made" : "replaced" },
  });
  return { id: changed._id, name: changed.name, seats: changed.seats, url: tableQrUrl(changed.qrToken!), rotatedAt: now };
}
