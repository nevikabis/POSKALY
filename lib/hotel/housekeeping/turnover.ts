import { and, eq, inArray, sql } from "drizzle-orm";
import { hotelHousekeepingEvents, hotelHousekeepingTasks, HOTEL_HOUSEKEEPING_LIVE_STATUSES, type HotelHousekeepingKind, type HotelHousekeepingPriority } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { newId } from "../../ids";

/**
 * BT Wave 2 Lane H3 (D-785): the two steps rooms.ts takes when a room's cleaning state changes, kept apart from the
 * housekeeping services so `setRoomState` reaches them without importing the board (no import cycle):
 *
 * - a room turned `dirty` gets a task (`turnover`) unless it has one still to finish: the insert meets the partial unique
 *   index `hotel_housekeeping_tasks_live_key` and does nothing, so a second dirty mark, the day's job and two requests at once
 *   never make two. The check-out (Lane H2) only has to call `setRoomState(… housekeeping: "dirty")`.
 * - a room marked `clean` or `inspected` by hand (the desk) finishes the room's live task as done (or inspected), so the
 *   board never shows a clean room with a task still open.
 */

export interface TaskSeed {
  roomId: string;
  locationId: string;
  kind: HotelHousekeepingKind;
  day: string;
  reservationId?: string | null;
  priority?: HotelHousekeepingPriority;
  notes?: string | null;
  createdBy?: string | null;
}

/** Makes the room's task unless one is still to be finished. Answers the new task's id, or null when one was there. */
export async function ensureHousekeepingTask(executor: Executor, seed: TaskSeed): Promise<string | null> {
  const id = newId();
  const [made] = await executor
    .insert(hotelHousekeepingTasks)
    .values({
      _id: id,
      locationId: seed.locationId,
      roomId: seed.roomId,
      kind: seed.kind,
      day: seed.day,
      status: "open",
      priority: seed.priority ?? "normal",
      reservationId: seed.reservationId ?? null,
      notes: seed.notes ?? null,
      createdBy: seed.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [hotelHousekeepingTasks.roomId],
      where: sql`${hotelHousekeepingTasks.status} in ('open', 'assigned', 'in_progress')`,
    })
    .returning({ id: hotelHousekeepingTasks._id });
  if (!made) return null;
  await executor.insert(hotelHousekeepingEvents).values({ _id: newId(), taskId: id, kind: "created", note: seed.kind, by: seed.createdBy ?? null });
  return id;
}

/** The desk marked the room clean or inspected: its live task is finished the same way (done, or done and inspected). */
export async function settleLiveTaskByHand(executor: Executor, roomId: string, state: "clean" | "inspected", userId: string | null): Promise<void> {
  const live = await executor
    .select({ id: hotelHousekeepingTasks._id, startedAt: hotelHousekeepingTasks.startedAt })
    .from(hotelHousekeepingTasks)
    .where(and(eq(hotelHousekeepingTasks.roomId, roomId), inArray(hotelHousekeepingTasks.status, [...HOTEL_HOUSEKEEPING_LIVE_STATUSES])))
    .limit(1);
  const task = live[0];
  if (!task) return;
  const now = new Date();
  await executor
    .update(hotelHousekeepingTasks)
    .set({
      status: state === "inspected" ? "inspected" : "done",
      startedAt: task.startedAt ?? now,
      doneAt: now,
      doneBy: userId,
      ...(state === "inspected" ? { inspectedAt: now, inspectedBy: userId } : {}),
      updatedAt: now,
    })
    .where(eq(hotelHousekeepingTasks._id, task.id));
  await executor.insert(hotelHousekeepingEvents).values({ _id: newId(), taskId: task.id, kind: state === "inspected" ? "inspected" : "done", note: "Marked at the desk", by: userId });
}
