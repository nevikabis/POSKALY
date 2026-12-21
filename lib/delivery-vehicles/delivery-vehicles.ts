import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { deliveries, deliveryVehicleAssignments, deliveryVehicles, salesOrders, users as staff, type DeliveryVehicleStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * BT Lane H Hardware (D-776; 00-shared-foundations.md "Vehicle ও driver", this lane's shared row): the shop's own delivery
 * vehicles (a truck, a van, a rickshaw van) and which one takes a delivery, with its driver. A shared feature (Settings →
 * Inventory "Delivery vehicles"; hardware starts with it on). Not a customer's vehicle (Auto Parts keeps those).
 *
 * A vehicle's registration is one per business (letters' case ignored); it is retired, never deleted. A delivery of a
 * sales order (`deliveries`, the wholesale flow) is assigned one active vehicle and a driver (the vehicle's usual driver
 * when none is named); the driver is also written to the delivery's own `driver_id`, so the delivery note and the driver's
 * list read it as before. A delivery still `ready` or `on_the_way` may be reassigned (the earlier assignment released); a
 * delivered or cancelled one keeps its record. A load above the vehicle's capacity is refused. Reads always answer; a write
 * while the switch is off is 400.
 */

export const VEHICLES_OFF_MESSAGE = "Delivery vehicles are switched off in Settings → Inventory";
export const VEHICLE_STATUSES = ["active", "maintenance", "retired"] as const;

export interface DeliveryVehicleView {
  id: string;
  registration: string;
  name: string | null;
  capacityKg: number | null;
  status: DeliveryVehicleStatus;
  defaultDriverId: string | null;
  defaultDriverName: string | null;
  note: string | null;
  /** Deliveries assigned and not yet delivered or cancelled. */
  openDeliveries: number;
}

export interface VehicleInput {
  registration: string;
  name?: string | null;
  capacityKg?: number | null;
  status?: DeliveryVehicleStatus;
  defaultDriverId?: string | null;
  note?: string | null;
}

export interface DeliveryAssignmentView {
  id: string;
  deliveryId: string;
  deliveryNumber: string;
  deliveryStatus: string;
  orderNumber: string;
  vehicleId: string;
  registration: string;
  driverId: string | null;
  driverName: string | null;
  loadKg: number | null;
  status: "assigned" | "released";
  assignedAt: string;
}

type Actor = { userId: string; scope: LocationScope };

export async function vehiclesOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).deliveryVehicles === true;
}

async function assertVehiclesOn(): Promise<void> {
  if (!(await vehiclesOn())) throw new ValidationError(VEHICLES_OFF_MESSAGE);
}

export function normalizeRegistration(value: string): string {
  return String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
}

export function vehicleProblems(input: VehicleInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const registration = normalizeRegistration(input.registration);
  if (!registration) errors.registration = ["Enter the registration number"];
  else if (registration.length > 40) errors.registration = ["At most 40 characters"];
  if (input.capacityKg !== undefined && input.capacityKg !== null && !(Number(input.capacityKg) > 0)) errors.capacityKg = ["The capacity is more than nothing"];
  if (input.status !== undefined && !(VEHICLE_STATUSES as readonly string[]).includes(input.status)) errors.status = ["Active, in maintenance or retired"];
  if (typeof input.name === "string" && input.name.trim().length > 120) errors.name = ["At most 120 characters"];
  return errors;
}

async function viewsOf(where: ReturnType<typeof eq> | undefined, executor: Executor): Promise<DeliveryVehicleView[]> {
  const open = executor
    .select({ vehicleId: deliveryVehicleAssignments.vehicleId, count: sql<number>`count(*)::int`.as("count") })
    .from(deliveryVehicleAssignments)
    .innerJoin(deliveries, eq(deliveries._id, deliveryVehicleAssignments.deliveryId))
    .where(and(eq(deliveryVehicleAssignments.status, "assigned"), inArray(deliveries.status, ["ready", "on_the_way"])))
    .groupBy(deliveryVehicleAssignments.vehicleId)
    .as("open");
  const rows = await executor
    .select({ vehicle: deliveryVehicles, driverName: staff.name, open: open.count })
    .from(deliveryVehicles)
    .leftJoin(staff, eq(staff.id, deliveryVehicles.defaultDriverId))
    .leftJoin(open, eq(open.vehicleId, deliveryVehicles._id))
    .where(where)
    .orderBy(asc(deliveryVehicles.registration));
  return rows.map(({ vehicle, driverName, open: count }) => ({
    id: String(vehicle._id),
    registration: vehicle.registration,
    name: vehicle.name ?? null,
    capacityKg: vehicle.capacityKg === null || vehicle.capacityKg === undefined ? null : Number(vehicle.capacityKg),
    status: vehicle.status,
    defaultDriverId: vehicle.defaultDriverId ? String(vehicle.defaultDriverId) : null,
    defaultDriverName: driverName ?? null,
    note: vehicle.note ?? null,
    openDeliveries: Number(count ?? 0),
  }));
}

export async function listVehicles(query: { status?: DeliveryVehicleStatus | "any" | null } = {}): Promise<DeliveryVehicleView[]> {
  const status = query.status ?? "any";
  return viewsOf(status === "any" ? undefined : eq(deliveryVehicles.status, status), db);
}

export async function readVehicle(vehicleId: string, executor: Executor = db): Promise<DeliveryVehicleView> {
  if (!isValidId(vehicleId)) throw new NotFoundError("Vehicle not found");
  const [view] = await viewsOf(eq(deliveryVehicles._id, vehicleId.toLowerCase()), executor);
  if (!view) throw new NotFoundError("Vehicle not found");
  return view;
}

async function checkDriver(driverId: string | null | undefined, executor: Executor): Promise<string | null> {
  if (!driverId) return null;
  if (!isValidId(driverId)) throw new ValidationError({ driverId: ["Driver not found"] });
  const [row] = await executor.select({ id: staff.id }).from(staff).where(eq(staff.id, driverId.toLowerCase())).limit(1);
  if (!row) throw new ValidationError({ driverId: ["Driver not found"] });
  return String(row.id);
}

function duplicate(error: unknown): never {
  if (isUniqueViolation(error)) throw new ValidationError({ registration: ["A vehicle with this registration exists"] });
  throw error;
}

export async function createVehicle(input: VehicleInput): Promise<DeliveryVehicleView> {
  await assertVehiclesOn();
  const problems = vehicleProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return withTransaction("vehicles.create", async (tx: Tx) => {
    const id = newId();
    try {
      await tx.insert(deliveryVehicles).values({
        _id: id,
        registration: normalizeRegistration(input.registration),
        name: input.name?.trim() || null,
        capacityKg: input.capacityKg === undefined || input.capacityKg === null ? null : Number(input.capacityKg),
        status: input.status ?? "active",
        defaultDriverId: await checkDriver(input.defaultDriverId, tx),
        note: input.note?.trim().slice(0, 500) || null,
      });
    } catch (error) {
      duplicate(error);
    }
    return readVehicle(id, tx);
  });
}

export async function updateVehicle(vehicleId: string, input: VehicleInput): Promise<DeliveryVehicleView> {
  await assertVehiclesOn();
  const problems = vehicleProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return withTransaction("vehicles.update", async (tx: Tx) => {
    const current = await readVehicle(vehicleId, tx);
    try {
      await tx
        .update(deliveryVehicles)
        .set({
          registration: normalizeRegistration(input.registration),
          name: input.name?.trim() || null,
          capacityKg: input.capacityKg === undefined || input.capacityKg === null ? null : Number(input.capacityKg),
          status: input.status ?? current.status,
          defaultDriverId: await checkDriver(input.defaultDriverId, tx),
          note: input.note?.trim().slice(0, 500) || null,
          updatedAt: new Date(),
        })
        .where(eq(deliveryVehicles._id, current.id));
    } catch (error) {
      duplicate(error);
    }
    return readVehicle(current.id, tx);
  });
}

async function assignmentViews(where: ReturnType<typeof eq> | ReturnType<typeof and>, executor: Executor, limit = 200): Promise<DeliveryAssignmentView[]> {
  const rows = await executor
    .select({
      assignment: deliveryVehicleAssignments,
      deliveryNumber: deliveries.number,
      deliveryStatus: deliveries.status,
      orderNumber: salesOrders.number,
      registration: deliveryVehicles.registration,
      driverName: staff.name,
    })
    .from(deliveryVehicleAssignments)
    .innerJoin(deliveries, eq(deliveries._id, deliveryVehicleAssignments.deliveryId))
    .innerJoin(salesOrders, eq(salesOrders._id, deliveries.orderId))
    .innerJoin(deliveryVehicles, eq(deliveryVehicles._id, deliveryVehicleAssignments.vehicleId))
    .leftJoin(staff, eq(staff.id, deliveryVehicleAssignments.driverId))
    .where(where)
    .orderBy(desc(deliveryVehicleAssignments.createdAt))
    .limit(limit);
  return rows.map(({ assignment, deliveryNumber, deliveryStatus, orderNumber, registration, driverName }) => ({
    id: String(assignment._id),
    deliveryId: String(assignment.deliveryId),
    deliveryNumber,
    deliveryStatus: String(deliveryStatus),
    orderNumber,
    vehicleId: String(assignment.vehicleId),
    registration,
    driverId: assignment.driverId ? String(assignment.driverId) : null,
    driverName: driverName ?? null,
    loadKg: assignment.loadKg === null || assignment.loadKg === undefined ? null : Number(assignment.loadKg),
    status: assignment.status,
    assignedAt: assignment.createdAt.toISOString(),
  }));
}

/** A delivery's vehicle now (null: none assigned). */
export async function deliveryVehicleOf(deliveryId: string): Promise<DeliveryAssignmentView | null> {
  if (!isValidId(deliveryId)) return null;
  const [view] = await assignmentViews(and(eq(deliveryVehicleAssignments.deliveryId, deliveryId.toLowerCase()), eq(deliveryVehicleAssignments.status, "assigned"))!, db, 1);
  return view ?? null;
}

/** A vehicle's trips, latest first (its use). */
export async function vehicleTrips(vehicleId: string, limit = 100): Promise<DeliveryAssignmentView[]> {
  const vehicle = await readVehicle(vehicleId);
  return assignmentViews(eq(deliveryVehicleAssignments.vehicleId, vehicle.id), db, Math.min(Math.max(Math.trunc(limit), 1), 500));
}

/** Assign (or reassign) a delivery's vehicle and driver; see the module comment. */
export async function assignDeliveryVehicle(input: { deliveryId: string; vehicleId: string; driverId?: string | null; loadKg?: number | null }, actor: Actor): Promise<DeliveryAssignmentView> {
  await assertVehiclesOn();
  if (!isValidId(input.deliveryId)) throw new NotFoundError("Delivery not found");
  if (input.loadKg !== undefined && input.loadKg !== null && !(Number(input.loadKg) >= 0)) throw new ValidationError({ loadKg: ["The load is 0 or more"] });
  const deliveryId = input.deliveryId.toLowerCase();
  await withTransaction("vehicles.assign", async (tx: Tx) => {
    const [delivery] = await tx.select({ id: deliveries._id, status: deliveries.status, fromLocationId: deliveries.fromLocationId }).from(deliveries).where(eq(deliveries._id, deliveryId)).for("update").limit(1);
    if (!delivery || !canAccessLocation(actor.scope, String(delivery.fromLocationId))) throw new NotFoundError("Delivery not found");
    if (delivery.status !== "ready" && delivery.status !== "on_the_way") throw new ConflictError("Only a delivery not yet delivered is given a vehicle");
    const vehicle = await readVehicle(input.vehicleId, tx);
    if (vehicle.status !== "active") throw new ValidationError({ vehicleId: ["The vehicle is not active"] });
    const loadKg = input.loadKg === undefined || input.loadKg === null ? null : Number(input.loadKg);
    if (loadKg !== null && vehicle.capacityKg !== null && loadKg > vehicle.capacityKg) throw new ValidationError({ loadKg: [`The load is above the vehicle's ${vehicle.capacityKg} kg`] });
    const driverId = (await checkDriver(input.driverId, tx)) ?? vehicle.defaultDriverId;
    const now = new Date();
    await tx
      .update(deliveryVehicleAssignments)
      .set({ status: "released", releasedAt: now, updatedAt: now })
      .where(and(eq(deliveryVehicleAssignments.deliveryId, deliveryId), eq(deliveryVehicleAssignments.status, "assigned")));
    await tx.insert(deliveryVehicleAssignments).values({ _id: newId(), deliveryId, vehicleId: vehicle.id, driverId, loadKg, status: "assigned", assignedBy: actor.userId });
    if (driverId) await tx.update(deliveries).set({ driverId, updatedAt: now }).where(and(eq(deliveries._id, deliveryId), ne(deliveries.status, "delivered")));
  });
  return (await deliveryVehicleOf(deliveryId))!;
}

/** Take the vehicle off a delivery not yet delivered (its record stays, released). */
export async function releaseDeliveryVehicle(deliveryId: string, actor: Actor): Promise<null> {
  await assertVehiclesOn();
  if (!isValidId(deliveryId)) throw new NotFoundError("Delivery not found");
  await withTransaction("vehicles.release", async (tx: Tx) => {
    const [delivery] = await tx.select({ id: deliveries._id, status: deliveries.status, fromLocationId: deliveries.fromLocationId }).from(deliveries).where(eq(deliveries._id, deliveryId.toLowerCase())).limit(1);
    if (!delivery || !canAccessLocation(actor.scope, String(delivery.fromLocationId))) throw new NotFoundError("Delivery not found");
    if (delivery.status === "delivered") throw new ConflictError("A delivered delivery keeps its vehicle");
    const now = new Date();
    await tx
      .update(deliveryVehicleAssignments)
      .set({ status: "released", releasedAt: now, updatedAt: now })
      .where(and(eq(deliveryVehicleAssignments.deliveryId, String(delivery.id)), eq(deliveryVehicleAssignments.status, "assigned")));
  });
  return null;
}
