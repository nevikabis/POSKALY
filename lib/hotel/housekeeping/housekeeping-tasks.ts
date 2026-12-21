import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelHousekeepingEvents,
  hotelHousekeepingTasks,
  hotelRooms,
  hotelRoomTypes,
  users as staff,
  HOTEL_HOUSEKEEPING_LIVE_STATUSES,
  type HotelHousekeepingEventKind,
  type HotelHousekeepingKind,
  type HotelHousekeepingPriority,
  type HotelHousekeepingState,
  type HotelHousekeepingTaskStatus,
  type HotelOccupancyState,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { staffRecipients } from "../../notifications/dispatch";
import { clean, failIf, idOrNotFound, isId, requireBranch, shopToday, textOrNull } from "../hotel-access";
import { checklistOfTask, recordChecklistIn, type TaskChecklistView } from "./checklists";
import { minibarCountOfTask, type MinibarCountView } from "./minibar";
import { tickProblems, type ChecklistTick } from "./checklist-rules";
import { outOfOrderOn } from "../reservations/stay-rules";
import { taskMoves, minutesBetween } from "./housekeeping-rules";
import { auditOf, HOTEL_OPS_KEYS, hotelOpsSettings, HOUSEKEEPING_READERS, requireOps, type HotelOpsActor } from "./ops-access";
import { ensureHousekeepingTask } from "./turnover";

/**
 * BT Wave 2 Lane H3 (D-785): the housekeeping board and its tasks.
 *
 * A task is made when a room turns dirty (rooms.ts `setRoomState`: the check-out), each day for a room staying over (the
 * daily job, housekeeping-jobs.ts), or by hand (`touch_up`). One task still to finish per room. Its life:
 *
 *   open → assigned (to a housekeeper) → in progress (started) → done (the room `clean`) → inspected (the room `inspected`)
 *   done or inspected → reopened with a reason (open again, the room `dirty`); a task still to finish may be cancelled.
 *
 * Inspection is a supervisor's: whoever holds `hotel.housekeeping` and did not clean the room. Minibar and amenity notes are
 * text on the task (`notes`), and every step is an event (append-only) with who and when; the housekeeping times are read from
 * the task's started, done and inspected instants. Every write is audited (`hotelHousekeepingTask`). Another branch's task is
 * 404. The board lists one branch's rooms by floor with their state and task: a short list (the branch's rooms).
 */

export interface TaskView {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  locationId: string;
  kind: HotelHousekeepingKind;
  day: string;
  status: HotelHousekeepingTaskStatus;
  priority: HotelHousekeepingPriority;
  reservationId: string | null;
  assignedTo: string | null;
  assignedName: string | null;
  startedAt: string | null;
  doneAt: string | null;
  doneBy: string | null;
  inspectedAt: string | null;
  inspectedBy: string | null;
  reopenCount: number;
  lastReopenReason: string | null;
  notes: string | null;
  /** Minutes from start to done (null until done). */
  cleaningMinutes: number | null;
  createdAt: string;
  can: { assign: boolean; start: boolean; finish: boolean; inspect: boolean; reopen: boolean; cancel: boolean };
}

export interface TaskEventView {
  id: string;
  kind: HotelHousekeepingEventKind;
  note: string | null;
  staffId: string | null;
  by: string | null;
  byName: string | null;
  at: string;
}

export interface TaskDetail extends TaskView {
  events: TaskEventView[];
  /** BT H6 (D-790): the room type's checklist, with the latest round's ticks once finished. */
  checklist: TaskChecklistView;
  /** HC lane D (D-813, HC-14): the minibar count taken at this stay-over cleaning, or null. */
  minibar: MinibarCountView | null;
}

type TaskRow = typeof hotelHousekeepingTasks.$inferSelect;

function taskView(row: TaskRow, room: { number: string; floor: string | null }, assignedName: string | null): TaskView {
  return {
    id: String(row._id),
    roomId: String(row.roomId),
    roomNumber: room.number,
    floor: room.floor ?? null,
    locationId: String(row.locationId),
    kind: row.kind,
    day: row.day,
    status: row.status,
    priority: row.priority,
    reservationId: row.reservationId ? String(row.reservationId) : null,
    assignedTo: row.assignedTo ? String(row.assignedTo) : null,
    assignedName,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    doneBy: row.doneBy ? String(row.doneBy) : null,
    inspectedAt: row.inspectedAt ? row.inspectedAt.toISOString() : null,
    inspectedBy: row.inspectedBy ? String(row.inspectedBy) : null,
    reopenCount: row.reopenCount,
    lastReopenReason: row.lastReopenReason ?? null,
    notes: row.notes ?? null,
    cleaningMinutes: minutesBetween(row.startedAt, row.doneAt),
    createdAt: row.createdAt.toISOString(),
    can: taskMoves(row.status),
  };
}

async function taskViews(where: SQL | undefined, limit: number, order: "board" | "recent" = "recent"): Promise<TaskView[]> {
  const rows = await db
    .select({ task: hotelHousekeepingTasks, number: hotelRooms.number, floor: hotelRooms.floor, assignedName: staff.name })
    .from(hotelHousekeepingTasks)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelHousekeepingTasks.roomId))
    .leftJoin(staff, eq(staff.id, hotelHousekeepingTasks.assignedTo))
    .where(where)
    .orderBy(...(order === "board" ? [asc(hotelRooms.floor), asc(hotelRooms.number)] : [desc(hotelHousekeepingTasks._id)]))
    .limit(limit);
  return rows.map((row) => taskView(row.task, { number: row.number, floor: row.floor ?? null }, row.assignedName ?? null));
}

// ── The board ───────────────────────────────────────────────────────────────────────────────

export interface BoardRoom {
  roomId: string;
  number: string;
  floor: string | null;
  roomType: string;
  occupancy: HotelOccupancyState;
  housekeeping: HotelHousekeepingState;
  outOfOrderToday: boolean;
  /** The task still to finish, or the latest one finished today. */
  task: TaskView | null;
}

export interface Board {
  locationId: string;
  day: string;
  floors: Array<{ floor: string | null; rooms: BoardRoom[] }>;
  /** Rooms by cleaning state, tasks by status (whole counts). */
  counts: { clean: number; dirty: number; inspected: number; outOfOrder: number; open: number; assigned: number; inProgress: number; done: number; inspectedTasks: number };
}

/** One branch's rooms by floor with their state and task (see the module comment). Optional filters: a floor, a task status. */
export async function housekeepingBoard(query: { locationId: string; floor?: string | null; status?: HotelHousekeepingTaskStatus | null; assignedTo?: string | null }, viewer: HotelOpsActor): Promise<Board> {
  requireOps(viewer, HOUSEKEEPING_READERS);
  const locationId = idOrNotFound(query.locationId, "Branch not found");
  requireBranch(viewer, locationId);
  const day = await shopToday();
  const rooms = await db
    .select({ room: hotelRooms, typeName: hotelRoomTypes.name })
    .from(hotelRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRooms.roomTypeId))
    .where(and(eq(hotelRooms.locationId, locationId), eq(hotelRooms.status, "active")))
    .orderBy(asc(hotelRooms.floor), asc(hotelRooms.sortOrder), asc(hotelRooms.number));
  const startOfDay = new Date(Date.now() - 24 * 3_600_000);
  const tasks = await taskViews(
    and(
      eq(hotelHousekeepingTasks.locationId, locationId),
      sql`(${hotelHousekeepingTasks.status} in ('open', 'assigned', 'in_progress') or (${hotelHousekeepingTasks.status} in ('done', 'inspected') and ${hotelHousekeepingTasks.updatedAt} >= ${startOfDay}))`,
    ),
    2000,
  );
  const taskOf = new Map<string, TaskView>();
  for (const task of tasks) {
    const known = taskOf.get(task.roomId);
    const live = (HOTEL_HOUSEKEEPING_LIVE_STATUSES as readonly string[]).includes(task.status);
    if (!known || (live && !(HOTEL_HOUSEKEEPING_LIVE_STATUSES as readonly string[]).includes(known.status))) taskOf.set(task.roomId, task);
  }
  const counts = { clean: 0, dirty: 0, inspected: 0, outOfOrder: 0, open: 0, assigned: 0, inProgress: 0, done: 0, inspectedTasks: 0 };
  const floors = new Map<string, BoardRoom[]>();
  for (const { room, typeName } of rooms) {
    const task = taskOf.get(room._id) ?? null;
    const outToday = outOfOrderOn(room, day);
    counts[room.housekeeping] += 1;
    if (outToday) counts.outOfOrder += 1;
    if (task) {
      if (task.status === "open") counts.open += 1;
      else if (task.status === "assigned") counts.assigned += 1;
      else if (task.status === "in_progress") counts.inProgress += 1;
      else if (task.status === "done") counts.done += 1;
      else if (task.status === "inspected") counts.inspectedTasks += 1;
    }
    if (query.floor !== undefined && query.floor !== null && query.floor !== "" && (room.floor ?? "") !== query.floor) continue;
    if (query.status && task?.status !== query.status) continue;
    if (query.assignedTo && task?.assignedTo !== query.assignedTo.toLowerCase()) continue;
    const key = room.floor ?? "";
    floors.set(key, [...(floors.get(key) ?? []), { roomId: room._id, number: room.number, floor: room.floor ?? null, roomType: typeName, occupancy: room.occupancy, housekeeping: room.housekeeping, outOfOrderToday: outToday, task }]);
  }
  return { locationId, day, floors: [...floors.entries()].map(([floor, list]) => ({ floor: floor || null, rooms: list })), counts };
}

/** The housekeepers of a branch (who holds `hotel.housekeeping` there): the assign picker. */
export async function housekeepers(locationId: string, viewer: HotelOpsActor): Promise<Array<{ id: string; name: string }>> {
  requireOps(viewer, HOUSEKEEPING_READERS);
  const id = idOrNotFound(locationId, "Branch not found");
  requireBranch(viewer, id);
  const people = await staffRecipients({ permission: HOTEL_OPS_KEYS.housekeeping, locationId: id });
  return people.flatMap((person) => (person.userId ? [{ id: person.userId, name: person.name ?? person.email ?? person.userId }] : []));
}

// ── History (paged) ─────────────────────────────────────────────────────────────────────────

export interface TaskQuery {
  locationId?: string | null;
  roomId?: string | null;
  status?: HotelHousekeepingTaskStatus | null;
  fromDay?: string | null;
  toDay?: string | null;
  limit?: number;
  cursor?: string | null;
}

/** Tasks newest first, a page at a time (`cursor`: the last task's id of the page before). */
export async function findTasks(query: TaskQuery, viewer: HotelOpsActor): Promise<{ items: TaskView[]; nextCursor: string | null }> {
  requireOps(viewer, HOUSEKEEPING_READERS);
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 200);
  const conditions: SQL[] = [];
  if (query.locationId) {
    const locationId = idOrNotFound(query.locationId, "Branch not found");
    requireBranch(viewer, locationId);
    conditions.push(eq(hotelHousekeepingTasks.locationId, locationId));
  } else if (viewer.scope.locationIds !== null) {
    conditions.push(inArray(hotelHousekeepingTasks.locationId, viewer.scope.locationIds.length ? [...viewer.scope.locationIds] : ["000000000000000000000000"]));
  }
  if (query.roomId) conditions.push(eq(hotelHousekeepingTasks.roomId, idOrNotFound(query.roomId, "Room not found")));
  if (query.status) conditions.push(eq(hotelHousekeepingTasks.status, query.status));
  if (query.fromDay) conditions.push(sql`${hotelHousekeepingTasks.day} >= ${query.fromDay}`);
  if (query.toDay) conditions.push(sql`${hotelHousekeepingTasks.day} < ${query.toDay}`);
  if (query.cursor && isId(query.cursor)) conditions.push(lt(hotelHousekeepingTasks._id, query.cursor.toLowerCase()));
  const rows = await taskViews(conditions.length ? and(...conditions) : undefined, limit + 1);
  const items = rows.slice(0, limit).filter((row) => canAccessLocation(viewer.scope, row.locationId));
  return { items, nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
}

export async function readTask(taskId: string, viewer: HotelOpsActor): Promise<TaskDetail> {
  requireOps(viewer, HOUSEKEEPING_READERS);
  const id = idOrNotFound(taskId, "Task not found");
  const [task] = await taskViews(eq(hotelHousekeepingTasks._id, id), 1);
  if (!task || !canAccessLocation(viewer.scope, task.locationId)) throw new NotFoundError("Task not found");
  const events = await db
    .select({ event: hotelHousekeepingEvents, byName: staff.name })
    .from(hotelHousekeepingEvents)
    .leftJoin(staff, eq(staff.id, hotelHousekeepingEvents.by))
    .where(eq(hotelHousekeepingEvents.taskId, id))
    .orderBy(asc(hotelHousekeepingEvents.createdAt));
  return {
    ...task,
    // BT H6 (D-790): the room's checklist and what this round ticked.
    checklist: await checklistOfTask(id),
    minibar: await minibarCountOfTask(id),
    events: events.map(({ event, byName }) => ({ id: String(event._id), kind: event.kind, note: event.note ?? null, staffId: event.staffId ? String(event.staffId) : null, by: event.by ? String(event.by) : null, byName: byName ?? null, at: event.createdAt.toISOString() })),
  };
}

// ── Steps ───────────────────────────────────────────────────────────────────────────────────

const userOf = (actor: HotelOpsActor) => (isId(actor.userId) ? actor.userId.toLowerCase() : null);

async function lockTask(tx: Tx, taskId: string, actor: HotelOpsActor): Promise<TaskRow & { roomNumber: string }> {
  const id = idOrNotFound(taskId, "Task not found");
  const [row] = await tx.select().from(hotelHousekeepingTasks).where(eq(hotelHousekeepingTasks._id, id)).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Task not found");
  const [room] = await tx.select({ number: hotelRooms.number }).from(hotelRooms).where(eq(hotelRooms._id, row.roomId)).limit(1);
  return { ...row, roomNumber: room?.number ?? "" };
}

async function record(tx: Tx, task: TaskRow & { roomNumber: string }, kind: HotelHousekeepingEventKind, actor: HotelOpsActor, extra: { note?: string | null; staffId?: string | null; status?: HotelHousekeepingTaskStatus } = {}): Promise<void> {
  await tx.insert(hotelHousekeepingEvents).values({ _id: newId(), taskId: task._id, kind, note: extra.note ?? null, staffId: extra.staffId ?? null, by: userOf(actor) });
  await audit(
    auditOf(actor),
    { action: "UPDATE", resource: "hotelHousekeepingTask", resourceId: String(task._id), resourceName: `Room ${task.roomNumber}`, changes: { before: { status: task.status }, after: { status: extra.status ?? task.status, step: kind }, summary: `Housekeeping ${kind}: room ${task.roomNumber}` } },
    { tx },
  );
}

async function setRoomCleaning(tx: Tx, roomId: string, state: HotelHousekeepingState, actor: HotelOpsActor): Promise<void> {
  const now = new Date();
  await tx.update(hotelRooms).set({ housekeeping: state, statusChangedAt: now, statusChangedBy: userOf(actor), updatedAt: now }).where(eq(hotelRooms._id, roomId));
}

function refuseUnless(allowed: boolean, status: HotelHousekeepingTaskStatus, step: string): void {
  if (!allowed) throw new ConflictError(`A task that is ${status.replace("_", " ")} cannot be ${step}`);
}

/** Makes a touch-up task by hand (a guest's request, a spill). 409 while the room has a task still to finish. */
export async function createTask(input: { roomId: string; priority?: HotelHousekeepingPriority; notes?: string | null; kind?: HotelHousekeepingKind }, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  const roomId = idOrNotFound(input.roomId, "Room not found");
  if (input.priority !== undefined && !["normal", "rush"].includes(input.priority)) throw new ValidationError({ priority: ["Normal or rush"] });
  if (clean(input.notes).length > 2000) throw new ValidationError({ notes: ["At most 2,000 characters"] });
  const [room] = await db.select({ locationId: hotelRooms.locationId, number: hotelRooms.number, status: hotelRooms.status }).from(hotelRooms).where(eq(hotelRooms._id, roomId)).limit(1);
  if (!room || !canAccessLocation(actor.scope, room.locationId)) throw new NotFoundError("Room not found");
  if (room.status !== "active") throw new ValidationError({ roomId: ["The room is archived"] });
  const day = await shopToday();
  const id = await withTransaction("hotel.housekeeping.create", async (tx: Tx) => {
    const made = await ensureHousekeepingTask(tx, { roomId, locationId: room.locationId, kind: input.kind ?? "touch_up", day, priority: input.priority ?? "normal", notes: textOrNull(input.notes), createdBy: userOf(actor) });
    if (!made) throw new ConflictError(`Room ${room.number} has a task still to finish`);
    await audit(auditOf(actor), { action: "CREATE", resource: "hotelHousekeepingTask", resourceId: made, resourceName: `Room ${room.number}`, changes: { after: { kind: input.kind ?? "touch_up" } } }, { tx });
    return made;
  });
  return readTask(id, actor);
}

export async function assignTask(taskId: string, input: { staffId: string }, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  if (!isId(input.staffId)) throw new ValidationError({ staffId: ["Pick a housekeeper"] });
  const staffId = input.staffId.toLowerCase();
  await withTransaction("hotel.housekeeping.assign", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    refuseUnless(taskMoves(task.status).assign, task.status, "assigned");
    const [person] = await tx.select({ id: staff.id, status: staff.status }).from(staff).where(eq(staff.id, staffId)).limit(1);
    if (!person || person.status !== "active") throw new ValidationError({ staffId: ["Not one of the active staff"] });
    const next: HotelHousekeepingTaskStatus = task.status === "in_progress" ? "in_progress" : "assigned";
    await tx.update(hotelHousekeepingTasks).set({ status: next, assignedTo: staffId, assignedAt: new Date(), updatedAt: new Date() }).where(eq(hotelHousekeepingTasks._id, task._id));
    await record(tx, task, "assigned", actor, { staffId, status: next });
  });
  return readTask(taskId, actor);
}

export async function startTask(taskId: string, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  await withTransaction("hotel.housekeeping.start", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    refuseUnless(taskMoves(task.status).start, task.status, "started");
    const now = new Date();
    await tx
      .update(hotelHousekeepingTasks)
      .set({ status: "in_progress", startedAt: now, startedBy: userOf(actor), assignedTo: task.assignedTo ?? userOf(actor), assignedAt: task.assignedAt ?? (userOf(actor) ? now : null), updatedAt: now })
      .where(eq(hotelHousekeepingTasks._id, task._id));
    await record(tx, task, "started", actor, { status: "in_progress" });
  });
  return readTask(taskId, actor);
}

/**
 * The room is clean: done (started now when it was not), the room `clean`; notes (minibar, amenities) kept. BT H6 (D-790): the
 * room type's checklist ticked (`checks`), one row per item for this round; an item not ticked is missing, its note kept and
 * listed in the step's note.
 */
export async function finishTask(taskId: string, input: { notes?: string | null; checks?: ChecklistTick[] }, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  if (clean(input.notes).length > 2000) throw new ValidationError({ notes: ["At most 2,000 characters"] });
  failIf(tickProblems(input.checks));
  await withTransaction("hotel.housekeeping.finish", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    refuseUnless(taskMoves(task.status).finish, task.status, "finished");
    const now = new Date();
    const missing = await recordChecklistIn(tx, task, input.checks ?? [], userOf(actor));
    const typed = input.notes === undefined ? task.notes : textOrNull(input.notes);
    const notes = missing ? [typed, missing].filter(Boolean).join(" · ").slice(0, 2000) : typed;
    await tx
      .update(hotelHousekeepingTasks)
      .set({ status: "done", startedAt: task.startedAt ?? now, startedBy: task.startedBy ?? userOf(actor), doneAt: now, doneBy: userOf(actor), notes, updatedAt: now })
      .where(eq(hotelHousekeepingTasks._id, task._id));
    await setRoomCleaning(tx, task.roomId, "clean", actor);
    await record(tx, task, "done", actor, { note: input.notes === undefined && !missing ? null : notes, status: "done" });
  });
  return readTask(taskId, actor);
}

/** HC lane D (D-813, HC-23): whether this member is the business's owner and the hotel lets the owner inspect their own cleaning. */
async function ownerMayInspectOwn(tx: Tx, userId: string): Promise<boolean> {
  if (!(await hotelOpsSettings()).ownerSelfInspect) return false;
  const [person] = await tx.select({ isOwner: staff.isOwner }).from(staff).where(eq(staff.id, userId)).limit(1);
  return person?.isOwner === true;
}

/** A supervisor passes the room: inspected (not by who cleaned it, unless the owner and HC-23's setting allows it), the room `inspected`. */
export async function inspectTask(taskId: string, input: { note?: string | null }, actor: HotelOpsActor): Promise<TaskDetail> {
  // BT H6 (D-790): a supervisor's key (still never one's own cleaning).
  requireOps(actor, HOTEL_OPS_KEYS.supervise, "Only a housekeeping supervisor inspects a room");
  await withTransaction("hotel.housekeeping.inspect", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    refuseUnless(taskMoves(task.status).inspect, task.status, "inspected");
    // HC lane D (D-813, HC-23): a small hotel's owner may pass their own cleaning when the setting allows it (off by default).
    if (task.doneBy && task.doneBy === userOf(actor) && !(await ownerMayInspectOwn(tx, task.doneBy))) throw new ConflictError("Someone other than the person who cleaned the room inspects it");
    const now = new Date();
    await tx.update(hotelHousekeepingTasks).set({ status: "inspected", inspectedAt: now, inspectedBy: userOf(actor), updatedAt: now }).where(eq(hotelHousekeepingTasks._id, task._id));
    await setRoomCleaning(tx, task.roomId, "inspected", actor);
    await record(tx, task, "inspected", actor, { note: textOrNull(input.note), status: "inspected" });
  });
  return readTask(taskId, actor);
}

/** Done or inspected, then found wanting: open again (assigned again when it had a housekeeper), the room `dirty`, the reason kept. */
export async function reopenTask(taskId: string, input: { reason: string }, actor: HotelOpsActor): Promise<TaskDetail> {
  // BT H6 (D-790): a supervisor's key.
  requireOps(actor, HOTEL_OPS_KEYS.supervise, "Only a housekeeping supervisor reopens a task");
  const reason = clean(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say what is still to be done"] });
  if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });
  try {
    await withTransaction("hotel.housekeeping.reopen", async (tx: Tx) => {
      const task = await lockTask(tx, taskId, actor);
      refuseUnless(taskMoves(task.status).reopen, task.status, "reopened");
      const next: HotelHousekeepingTaskStatus = task.assignedTo ? "assigned" : "open";
      await tx
        .update(hotelHousekeepingTasks)
        .set({ status: next, startedAt: null, startedBy: null, doneAt: null, doneBy: null, inspectedAt: null, inspectedBy: null, reopenCount: sql`${hotelHousekeepingTasks.reopenCount} + 1`, lastReopenReason: reason, updatedAt: new Date() })
        .where(eq(hotelHousekeepingTasks._id, task._id));
      await setRoomCleaning(tx, task.roomId, "dirty", actor);
      await record(tx, task, "reopened", actor, { note: reason, status: next });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("The room has another task still to finish: work on that one");
    throw error;
  }
  return readTask(taskId, actor);
}

export async function cancelTask(taskId: string, input: { reason?: string | null }, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  await withTransaction("hotel.housekeeping.cancel", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    refuseUnless(taskMoves(task.status).cancel, task.status, "cancelled");
    const now = new Date();
    await tx.update(hotelHousekeepingTasks).set({ status: "cancelled", cancelledAt: now, cancelledBy: userOf(actor), updatedAt: now }).where(eq(hotelHousekeepingTasks._id, task._id));
    await record(tx, task, "cancelled", actor, { note: textOrNull(input.reason), status: "cancelled" });
  });
  return readTask(taskId, actor);
}

/** The task's notes (minibar used, amenities short, anything for the next shift). */
export async function noteTask(taskId: string, input: { notes: string | null }, actor: HotelOpsActor): Promise<TaskDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.housekeeping);
  if (clean(input.notes).length > 2000) throw new ValidationError({ notes: ["At most 2,000 characters"] });
  await withTransaction("hotel.housekeeping.note", async (tx: Tx) => {
    const task = await lockTask(tx, taskId, actor);
    if (task.status === "cancelled") throw new ConflictError("A cancelled task takes no notes");
    await tx.update(hotelHousekeepingTasks).set({ notes: textOrNull(input.notes), updatedAt: new Date() }).where(eq(hotelHousekeepingTasks._id, task._id));
    await record(tx, task, "noted", actor, { note: textOrNull(input.notes) });
  });
  return readTask(taskId, actor);
}
