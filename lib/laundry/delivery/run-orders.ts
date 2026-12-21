import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { laundryErrands, laundryRunOrders } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { businessDay, dayEnd, dayStart, isDay, resolveTimeZone } from "../../dates/business-time";
import type { JobActor } from "../../service-jobs/job-actor";
import { getSettingsLean } from "../../settings/settings-store";
import { idOrNotFound, mayDo } from "../laundry-access";
import { moveInOrder, runOrder } from "./delivery-rules";
import { readRiderRow, riderOfStaff } from "./riders";

/**
 * BT Wave 3 Lane L3 (D-787, 11-laundry.md "Pickup ও delivery"): a rider's run list in a set order. The dispatcher (`jobs.update`)
 * or the rider themselves moves a run up or down; the day's order is saved (`laundry_run_orders`, one per rider and business
 * day: the errands' ids first to last), and the run list and its printed run sheet follow it (runs not in it come after, by
 * window). Moving a run on a list written by window first saves that order, then the move.
 */

export async function savedRunOrder(riderId: string, day: string, executor: Executor = getDb()): Promise<string[]> {
  const [row] = await executor.select({ ids: laundryRunOrders.errandIds }).from(laundryRunOrders).where(and(eq(laundryRunOrders.riderId, riderId), eq(laundryRunOrders.day, day))).limit(1);
  return row ? [...row.ids] : [];
}

async function dayWindow(day: string | null | undefined, now: Date): Promise<{ day: string; from: Date; to: Date }> {
  const settings = await getSettingsLean();
  const zone = resolveTimeZone((settings as { general?: { timezone?: unknown } }).general?.timezone);
  const which = day && isDay(day) ? day : businessDay(now, zone);
  return { day: which, from: dayStart(which, zone), to: dayEnd(which, zone) };
}

export interface RunOrderView {
  riderId: string;
  day: string;
  errandIds: string[];
}

export async function moveErrandInRun(input: { riderId?: string | null; day?: string | null; errandId: string; direction: "up" | "down" }, actor: JobActor, now: Date = new Date()): Promise<RunOrderView> {
  if (input.direction !== "up" && input.direction !== "down") throw new ValidationError({ direction: ["Up or down"] });
  const errandId = idOrNotFound(input.errandId, "Pickup or delivery");
  let riderId = input.riderId ? idOrNotFound(input.riderId, "Rider") : null;
  const mine = mayDo(actor, "laundry.rider") ? await riderOfStaff(actor.operator.id) : null;
  if (!riderId) {
    if (!mine) throw new NotFoundError("You are not a rider: add yourself in Laundry › Riders");
    riderId = mine._id;
  }
  if (!mayDo(actor, "jobs.update") && (!mine || mine._id !== riderId)) throw new AuthorizationError("A rider orders their own runs; the dispatcher orders anyone's");
  const rider = await readRiderRow(riderId, actor);
  const window = await dayWindow(input.day, now);

  const ids = await withTransaction("laundry.run_order.move", async (tx) => {
    const rows = await tx
      .select({ id: laundryErrands._id, number: laundryErrands.number, windowStart: laundryErrands.windowStart, locationId: laundryErrands.locationId })
      .from(laundryErrands)
      .where(and(eq(laundryErrands.riderId, rider._id), lte(laundryErrands.windowStart, window.to), gte(laundryErrands.windowEnd, window.from), sql`${laundryErrands.status} <> 'cancelled'`))
      .orderBy(asc(laundryErrands.windowStart))
      .limit(200);
    const visible = rows.filter((row) => canAccessLocation(actor.scope, row.locationId));
    const current = runOrder(visible, await savedRunOrder(rider._id, window.day, tx)).map((row) => row.id);
    const next = moveInOrder(current, errandId, input.direction);
    if (!next) throw new NotFoundError("Pickup or delivery on this rider's list for the day");
    await tx
      .insert(laundryRunOrders)
      .values({ riderId: rider._id, day: window.day, errandIds: next, updatedBy: actor.operator.id })
      .onConflictDoUpdate({ target: [laundryRunOrders.riderId, laundryRunOrders.day], set: { errandIds: next, updatedBy: actor.operator.id, updatedAt: now } });
    await audit(actor.audit, { action: "UPDATE", resource: "laundryRunOrder", resourceId: rider._id, resourceName: window.day, changes: { before: { order: current }, after: { order: next } } }, { tx });
    return next;
  });
  return { riderId: rider._id, day: window.day, errandIds: ids };
}
