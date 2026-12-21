import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { laundryRiders, locations, users as staff, type LaundryRowStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { isValidId } from "../../ids";
import type { JobActor } from "../../service-jobs/job-actor";
import { idOrNotFound, idOrNull, requireKey, textOrNull } from "../laundry-access";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Pickup ও delivery"): a laundry's riders are its staff members (`staff`), each
 * with a phone, a vehicle and the branch they ride for (none: every branch). One active rider row per staff member. The
 * register is `jobs.manage`'s; a rider signs in as themselves and sees their own run list (errands.ts `riderRunList`).
 */

export interface RiderView {
  id: string;
  staffId: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  phone: string | null;
  vehicle: string | null;
  status: LaundryRowStatus;
}

type RiderRow = typeof laundryRiders.$inferSelect;

export async function riderViews(rows: readonly RiderRow[], executor: Executor = getDb()): Promise<RiderView[]> {
  if (rows.length === 0) return [];
  const staffIds = [...new Set(rows.map((row) => row.staffId))];
  const placeIds = [...new Set(rows.map((row) => row.locationId).filter((id): id is string => Boolean(id)))];
  const [people, places] = await Promise.all([
    executor.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, staffIds)),
    placeIds.length ? executor.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, placeIds)) : Promise.resolve([]),
  ]);
  const nameBy = new Map(people.map((person) => [String(person.id), person.name]));
  const placeBy = new Map(places.map((place) => [place.id, place.name]));
  return rows.map((row) => ({
    id: row._id,
    staffId: row.staffId,
    name: nameBy.get(row.staffId) ?? "",
    locationId: row.locationId ?? null,
    locationName: row.locationId ? (placeBy.get(row.locationId) ?? null) : null,
    phone: row.phone ?? null,
    vehicle: row.vehicle ?? null,
    status: row.status,
  }));
}

/** A rider of the actor's branches (one of every branch counts), else not found. */
export async function readRiderRow(id: string, actor: JobActor, executor: Executor = getDb()): Promise<RiderRow> {
  const [row] = await executor.select().from(laundryRiders).where(eq(laundryRiders._id, idOrNotFound(id, "Rider"))).limit(1);
  if (!row || (row.locationId && !canAccessLocation(actor.scope, row.locationId))) throw new NotFoundError("Rider");
  return row;
}

/** The actor's own active rider row (a rider's run list), or null. */
export async function riderOfStaff(staffId: string, executor: Executor = getDb()): Promise<RiderRow | null> {
  if (!isValidId(staffId)) return null;
  const [row] = await executor.select().from(laundryRiders).where(and(eq(laundryRiders.staffId, staffId.toLowerCase()), eq(laundryRiders.status, "active"))).limit(1);
  return row ?? null;
}

export async function listRiders(query: { locationId?: string | null; includeArchived?: boolean }, actor: JobActor): Promise<RiderView[]> {
  const conditions = [];
  if (!query.includeArchived) conditions.push(eq(laundryRiders.status, "active"));
  const rows = await getDb()
    .select()
    .from(laundryRiders)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(laundryRiders.createdAt))
    .limit(500);
  const locationId = query.locationId ? idOrNotFound(query.locationId, "Branch") : null;
  const visible = rows.filter((row) => (!row.locationId || canAccessLocation(actor.scope, row.locationId)) && (!locationId || !row.locationId || row.locationId === locationId));
  return (await riderViews(visible)).sort((a, b) => a.name.localeCompare(b.name));
}

export interface RiderInput {
  staffId: string;
  locationId?: string | null;
  phone?: string | null;
  vehicle?: string | null;
}

export async function saveRider(idValue: string | null, input: RiderInput, actor: JobActor): Promise<RiderView> {
  requireKey(actor, "jobs.manage", "The riders need access to the service counter's settings");
  const staffId = idOrNotFound(input.staffId, "Staff member");
  const locationId = idOrNull(input.locationId, "locationId");
  if (locationId && !canAccessLocation(actor.scope, locationId)) throw new ValidationError({ locationId: ["Choose a branch you work at"] });
  try {
    const id = await withTransaction("laundry.rider.save", async (tx) => {
      const [person] = await tx.select({ id: staff.id, name: staff.name, status: staff.status }).from(staff).where(eq(staff.id, staffId)).limit(1);
      if (!person) throw new ValidationError({ staffId: ["Not one of the staff"] });
      if (person.status !== "active") throw new ValidationError({ staffId: [`${person.name} is not an active staff member`] });
      const values = { staffId: String(person.id), locationId, phone: textOrNull(input.phone, 40), vehicle: textOrNull(input.vehicle, 120), updatedAt: new Date() };
      if (idValue) {
        const row = await readRiderRow(idValue, actor, tx);
        await tx.update(laundryRiders).set(values).where(eq(laundryRiders._id, row._id));
        await audit(actor.audit, { action: "UPDATE", resource: "laundryRider", resourceId: row._id, resourceName: person.name, changes: { after: { phone: values.phone, vehicle: values.vehicle, locationId } } }, { tx });
        return row._id;
      }
      const [made] = await tx.insert(laundryRiders).values(values).returning({ id: laundryRiders._id });
      await audit(actor.audit, { action: "CREATE", resource: "laundryRider", resourceId: made!.id, resourceName: person.name, changes: { after: { phone: values.phone, vehicle: values.vehicle, locationId } } }, { tx });
      return made!.id;
    });
    return (await riderViews([await readRiderRow(id, actor)]))[0]!;
  } catch (error) {
    if (isUniqueViolation(error) && uniqueViolationConstraint(error) === "laundry_riders_staff_key") throw new ConflictError("This staff member is already a rider");
    throw error;
  }
}

export async function setRiderStatus(id: string, status: LaundryRowStatus, actor: JobActor): Promise<RiderView> {
  requireKey(actor, "jobs.manage", "The riders need access to the service counter's settings");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  try {
    await withTransaction("laundry.rider.status", async (tx) => {
      const row = await readRiderRow(id, actor, tx);
      await tx.update(laundryRiders).set({ status, updatedAt: new Date() }).where(eq(laundryRiders._id, row._id));
      await audit(actor.audit, { action: "UPDATE", resource: "laundryRider", resourceId: row._id, changes: { after: { status } } }, { tx });
    });
  } catch (error) {
    if (isUniqueViolation(error) && uniqueViolationConstraint(error) === "laundry_riders_staff_key") throw new ConflictError("This staff member is already a rider");
    throw error;
  }
  return (await riderViews([await readRiderRow(id, actor)]))[0]!;
}
