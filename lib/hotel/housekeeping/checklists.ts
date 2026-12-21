import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelHousekeepingChecks, hotelHousekeepingTasks, hotelRooms, hotelRoomChecklistItems, hotelRoomTypes } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { clean, HOTEL_KEYS, idOrNotFound, wholeIn } from "../hotel-access";
import { checklistOutcome, itemLabelProblem, type ChecklistTick } from "./checklist-rules";
import { auditOf, HOTEL_OPS_KEYS, HOUSEKEEPING_READERS, requireOps, type HotelOpsActor } from "./ops-access";

/**
 * BT Wave 3 Lane H6 (D-790): room checklists. Each room type has its list of what a cleaned room is checked for, kept by a
 * housekeeping supervisor (`hotel.housekeeping_supervise`) or `hotel.setup`; an item is archived, never deleted (the ticks
 * keep its words). Finishing a task ticks the room's list (housekeeping-tasks.ts `finishTask` → `recordChecklistIn`), one row
 * per item per round (`hotel_housekeeping_checks_item_key`), append-only.
 */

const CHECKLIST_KEEPERS = [HOTEL_OPS_KEYS.supervise, HOTEL_KEYS.setup] as const;
const LABEL_KEY = "hotel_room_checklist_items_label_key";

export interface ChecklistItemView {
  id: string;
  roomTypeId: string;
  label: string;
  sortOrder: number;
}

export interface TaskChecklistView {
  items: ChecklistItemView[];
  /** The round ticked last (the task's reopen count when it was finished); null before any finish. */
  round: number | null;
  ticks: Array<{ itemId: string; label: string; ticked: boolean; note: string | null; at: string }>;
}

const itemView = (row: typeof hotelRoomChecklistItems.$inferSelect): ChecklistItemView => ({ id: String(row._id), roomTypeId: String(row.roomTypeId), label: row.label, sortOrder: row.sortOrder });

async function activeItemsOf(executor: Executor, roomTypeId: string) {
  return executor
    .select()
    .from(hotelRoomChecklistItems)
    .where(and(eq(hotelRoomChecklistItems.roomTypeId, roomTypeId), eq(hotelRoomChecklistItems.status, "active")))
    .orderBy(asc(hotelRoomChecklistItems.sortOrder), asc(hotelRoomChecklistItems._id));
}

/** A room type's checklist (any housekeeping reader). */
export async function roomTypeChecklist(roomTypeId: string, viewer: HotelOpsActor): Promise<ChecklistItemView[]> {
  requireOps(viewer, [...HOUSEKEEPING_READERS, HOTEL_OPS_KEYS.supervise]);
  const id = idOrNotFound(roomTypeId, "Room type not found");
  const [type] = await db.select({ id: hotelRoomTypes._id }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, id)).limit(1);
  if (!type) throw new NotFoundError("Room type not found");
  return (await activeItemsOf(db, id)).map(itemView);
}

/** Adds an item to a room type's checklist. */
export async function addChecklistItem(roomTypeId: string, input: { label: string; sortOrder?: number }, actor: HotelOpsActor): Promise<ChecklistItemView[]> {
  requireOps(actor, CHECKLIST_KEEPERS);
  const id = idOrNotFound(roomTypeId, "Room type not found");
  const problem = itemLabelProblem(input.label);
  if (problem) throw new ValidationError({ label: [problem] });
  if (input.sortOrder !== undefined && !wholeIn(input.sortOrder, 0, 999)) throw new ValidationError({ sortOrder: ["0 to 999"] });
  const label = clean(input.label);
  try {
    await withTransaction("hotel.checklist.add", async (tx) => {
      const [type] = await tx.select({ id: hotelRoomTypes._id, name: hotelRoomTypes.name }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, id)).limit(1);
      if (!type) throw new NotFoundError("Room type not found");
      const itemId = newId();
      await tx.insert(hotelRoomChecklistItems).values({ _id: itemId, roomTypeId: id, label, sortOrder: input.sortOrder ?? 0 });
      await audit(auditOf(actor), { action: "CREATE", resource: "hotelRoomChecklist", resourceId: itemId, resourceName: `${type.name}: ${label}`, changes: { after: { label } } }, { tx });
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === LABEL_KEY) throw new ValidationError({ label: ["This room type's checklist has it already"] });
    throw error;
  }
  return (await activeItemsOf(db, id)).map(itemView);
}

/** Takes an item off the checklist (archived: the ticks keep its words). */
export async function archiveChecklistItem(itemId: string, actor: HotelOpsActor): Promise<ChecklistItemView[]> {
  requireOps(actor, CHECKLIST_KEEPERS);
  const id = idOrNotFound(itemId, "Checklist item not found");
  const roomTypeId = await withTransaction("hotel.checklist.archive", async (tx) => {
    const [row] = await tx.select().from(hotelRoomChecklistItems).where(eq(hotelRoomChecklistItems._id, id)).for("update").limit(1);
    if (!row) throw new NotFoundError("Checklist item not found");
    if (row.status !== "active") throw new ConflictError("This item is off the checklist already");
    await tx.update(hotelRoomChecklistItems).set({ status: "archived", updatedAt: new Date() }).where(eq(hotelRoomChecklistItems._id, id));
    await audit(auditOf(actor), { action: "DELETE", resource: "hotelRoomChecklist", resourceId: id, resourceName: row.label, changes: { before: { status: "active" }, after: { status: "archived" } } }, { tx });
    return String(row.roomTypeId);
  });
  return (await activeItemsOf(db, roomTypeId)).map(itemView);
}

/**
 * Inside the finish's transaction: ticks the room's checklist for this round (the task's reopen count). Answers the missing
 * items' line, or null. A tick naming an item not on the room's checklist is refused (400).
 */
export async function recordChecklistIn(tx: Tx, task: { _id: string; roomId: string; reopenCount: number }, ticks: readonly ChecklistTick[], by: string | null): Promise<string | null> {
  const [room] = await tx.select({ roomTypeId: hotelRooms.roomTypeId }).from(hotelRooms).where(eq(hotelRooms._id, task.roomId)).limit(1);
  if (!room) return null;
  const items = await activeItemsOf(tx, String(room.roomTypeId));
  const outcome = checklistOutcome(items.map((item) => ({ id: String(item._id), label: item.label })), ticks);
  if (outcome.unknown.length) throw new ValidationError({ checks: ["An item that is not on this room's checklist"] });
  if (!outcome.rows.length) return null;
  await tx
    .insert(hotelHousekeepingChecks)
    .values(outcome.rows.map((row) => ({ _id: newId(), taskId: task._id, itemId: row.itemId, label: row.label, round: task.reopenCount, ticked: row.ticked, note: row.note, checkedBy: by })))
    .onConflictDoNothing();
  return outcome.missing;
}

/** A task's checklist: its room type's items and the latest round's ticks. */
export async function checklistOfTask(taskId: string): Promise<TaskChecklistView> {
  const [task] = await db.select({ roomTypeId: hotelRooms.roomTypeId }).from(hotelHousekeepingTasks).innerJoin(hotelRooms, eq(hotelRooms._id, hotelHousekeepingTasks.roomId)).where(eq(hotelHousekeepingTasks._id, taskId)).limit(1);
  if (!task) return { items: [], round: null, ticks: [] };
  const items = (await activeItemsOf(db, String(task.roomTypeId))).map(itemView);
  const [last] = await db.select({ round: hotelHousekeepingChecks.round }).from(hotelHousekeepingChecks).where(eq(hotelHousekeepingChecks.taskId, taskId)).orderBy(desc(hotelHousekeepingChecks.round)).limit(1);
  if (!last) return { items, round: null, ticks: [] };
  const rows = await db
    .select()
    .from(hotelHousekeepingChecks)
    .where(and(eq(hotelHousekeepingChecks.taskId, taskId), eq(hotelHousekeepingChecks.round, last.round)))
    .orderBy(asc(hotelHousekeepingChecks.createdAt), asc(hotelHousekeepingChecks._id));
  return { items, round: last.round, ticks: rows.map((row) => ({ itemId: String(row.itemId), label: row.label, ticked: row.ticked, note: row.note ?? null, at: row.createdAt.toISOString() })) };
}
