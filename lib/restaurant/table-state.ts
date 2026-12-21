import "server-only";

import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { ConflictError, NotFoundError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { db } from "@/lib/pg/client";
import { rstTables, rstTabs, saleDrafts } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { restaurantSettings } from "./restaurant-switch";
import { NO_TABS_RIGHT, TABS_RIGHT, assertMay, isId, scopeOfActor } from "./tab-store";

/**
 * A table waiting to be cleared (Posmic RST16, D-372, RG-18). With Settings → Restaurant's `clearTables` on (off by
 * default), a table whose last open tab closes (paid through the sale hook, cancelled, moved to another table or merged
 * away) is marked `needs_clearing_since`, in that change's own transaction; the floor shows it as "needs clearing" until
 * someone with `restaurant.tables` marks it cleared, or a tab opens there (which clears it too). Each change moves the
 * branch's change counter (notify.ts).
 *
 * The count of open tabs is read in the change's snapshot: a tab another device opens at the same moment may leave the
 * mark on a busy table for a moment. The tab's open clears it again, and the mark is a hint on the floor, not a rule.
 *
 * v1.1: a table is blocked by its row's `blocked_reason` (and `blocked_until`), which nothing in v1.1 sets yet;
 * a blocked table is not seated. Posmic's block and unblock actions come with a later card.
 */

export interface TableStateView {
  id: string;
  locationId: string;
  needsClearingSince: Date | null;
}

/**
 * The tables tabs just left (closed, moved or merged away): each one with no open tab left, other than `leaving`, is
 * marked to be cleared, when the business clears tables. Called in the change's transaction, after its writes.
 */
export async function markTablesLeft(tx: Tx, tableIds: ReadonlyArray<string | null | undefined>, now: Date, leaving: readonly string[] = []): Promise<void> {
  const tables = [...new Set(tableIds.filter((id): id is string => typeof id === "string" && id !== ""))].sort();
  if (tables.length === 0 || !(await restaurantSettings()).clearTables) return;
  for (const tableId of tables) {
    const [open] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(rstTabs)
      .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
      .where(and(eq(rstTabs.tableId, tableId), eq(saleDrafts.status, "open"), leaving.length > 0 ? notInArray(rstTabs.draftId, [...leaving]) : undefined));
    if ((open?.count ?? 0) > 0) continue;
    const [marked] = await tx
      .update(rstTables)
      .set({ needsClearingSince: now })
      .where(and(eq(rstTables._id, tableId), isNull(rstTables.needsClearingSince)))
      .returning({ locationId: rstTables.locationId });
    if (marked) await bumpBranchChanges(tx, marked.locationId, now);
  }
}

/** A tab opened or moved to the table: a mark to clear it goes (whatever the setting: a table taken is not waiting). */
export async function tableTakenAgain(tx: Tx, tableId: string, now: Date): Promise<void> {
  const [cleared] = await tx
    .update(rstTables)
    .set({ needsClearingSince: null })
    .where(and(eq(rstTables._id, tableId), isNotNull(rstTables.needsClearingSince)))
    .returning({ locationId: rstTables.locationId });
  if (cleared) await bumpBranchChanges(tx, cleared.locationId, now);
}

/** The branch's tables waiting to be cleared, by id (the floor reads it with the floor plan). */
export async function tablesToClear(locationId: string, tableIds?: readonly string[]): Promise<Map<string, Date>> {
  const rows = await db
    .select({ id: rstTables._id, since: rstTables.needsClearingSince })
    .from(rstTables)
    .where(and(eq(rstTables.locationId, locationId), isNotNull(rstTables.needsClearingSince), tableIds && tableIds.length > 0 ? inArray(rstTables._id, [...tableIds]) : undefined));
  return new Map(rows.flatMap((row) => (row.since ? [[row.id, row.since] as const] : [])));
}

/**
 * Marks a table cleared (`restaurant.tables`): its mark goes, and the branch's screens hear it. A table already clear
 * answers as it is; another branch's table (outside the person's branches) is not found.
 */
export async function clearTable(actor: TabActor, tableId: string, options: { now?: Date } = {}): Promise<TableStateView> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const now = options.now ?? new Date();
  const id = String(tableId ?? "").trim().toLowerCase();
  const [table] = isId(id)
    ? await db.select({ id: rstTables._id, locationId: rstTables.locationId, needsClearingSince: rstTables.needsClearingSince }).from(rstTables).where(eq(rstTables._id, id)).limit(1)
    : [];
  if (!table || !canAccessLocation(scopeOfActor(actor), table.locationId)) throw new NotFoundError("Table");
  if (!table.needsClearingSince) return table;
  await withTransaction("restaurant.table.clear", async (tx) => {
    const [cleared] = await tx
      .update(rstTables)
      .set({ needsClearingSince: null })
      .where(and(eq(rstTables._id, table.id), isNotNull(rstTables.needsClearingSince)))
      .returning({ locationId: rstTables.locationId });
    if (cleared) await bumpBranchChanges(tx, cleared.locationId, now);
  });
  return { ...table, needsClearingSince: null };
}

/** A block that has run out is no block: the table is free again without anyone clearing it. */
export function blockIsActive(table: { blockedReason: string | null; blockedUntil: Date | null }, now: Date): boolean {
  return Boolean(table.blockedReason) && (table.blockedUntil === null || table.blockedUntil.getTime() > now.getTime());
}

/** A blocked table cannot be seated: opening a tab at it, or moving one to it, calls this in its transaction. */
export async function assertTableSeatable(tx: Tx, tableId: string, now: Date = new Date()): Promise<void> {
  const [row] = await tx.select({ reason: rstTables.blockedReason, until: rstTables.blockedUntil }).from(rstTables).where(eq(rstTables._id, tableId)).limit(1);
  if (row && blockIsActive({ blockedReason: row.reason, blockedUntil: row.until }, now)) throw new ConflictError(`This table is blocked: ${row.reason}`);
}
