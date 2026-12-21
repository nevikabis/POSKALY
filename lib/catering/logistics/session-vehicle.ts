import { sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { CateringActor } from "../catering-actor";
import { failIf, isId, isOpenEvent, LOGISTICS_READERS, LOGISTICS_WRITERS, problemsBag, requireCatering, rowsOf, sessionFor, type SessionFacts } from "./logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 14): the vehicle, driver and departure of a session. They are C1's
 * columns on `ctr_event_sessions` (§9.4: `vehicle_id`, `driver_staff_id`, `depart_at`); this lane writes them. A vehicle is
 * one of the business's delivery vehicles (not retired); the driver a member of staff (the vehicle's usual driver when none
 * is picked). Another planned session the same day with the same vehicle or driver is not refused: it comes back as a warning
 * (a van can do two trips). The transport cost goes to the event's project once the session was served (session-costs.ts).
 */

export interface VehicleInput {
  vehicleId?: string | null;
  driverStaffId?: string | null;
  departAt?: string | null;
}

export interface VehicleOption {
  id: string;
  registration: string;
  name: string | null;
  status: string;
  defaultDriverId: string | null;
}

/** The vehicles and the staff who may drive (the pickers). */
export async function vehicleOptions(actor: CateringActor): Promise<{ vehicles: VehicleOption[]; drivers: Array<{ id: string; name: string }> }> {
  requireCatering(actor, LOGISTICS_READERS);
  const vehicles = await rowsOf(db, sql`select id, registration, name, status, default_driver_id from delivery_vehicles where status <> 'retired' order by registration limit 200`);
  const drivers = await rowsOf(db, sql`select id, name from staff order by name limit 500`);
  return {
    vehicles: vehicles.map((row) => ({ id: String(row.id), registration: String(row.registration), name: row.name ? String(row.name) : null, status: String(row.status), defaultDriverId: row.default_driver_id ? String(row.default_driver_id) : null })),
    drivers: drivers.map((row) => ({ id: String(row.id), name: String(row.name) })),
  };
}

/** Sets (or clears, with nulls) the session's vehicle, driver and departure; answers the session and any clash. */
export async function setSessionVehicle(sessionId: string, input: VehicleInput, actor: CateringActor): Promise<{ session: SessionFacts; warnings: string[] }> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const { problems, add } = problemsBag();
  if (input.vehicleId && !isId(input.vehicleId)) add("vehicleId", "Vehicle not found");
  if (input.driverStaffId && !isId(input.driverStaffId)) add("driverStaffId", "Not one of the staff");
  if (input.departAt && Number.isNaN(Date.parse(input.departAt))) add("departAt", "A date and time");
  failIf(problems);
  const vehicleId = input.vehicleId ? input.vehicleId.toLowerCase() : null;
  let driverStaffId = input.driverStaffId ? input.driverStaffId.toLowerCase() : null;
  const departAt = input.departAt ? new Date(input.departAt) : null;

  const warnings: string[] = [];
  const id = await withTransaction("catering.session.vehicle", async (tx) => {
    warnings.length = 0;
    const { session, event } = await sessionFor(tx, sessionId, actor);
    if (!isOpenEvent(event.status)) throw new ConflictError(`Event ${event.number} is ${event.status}`);
    if (session.status === "cancelled") throw new ConflictError(`Session ${session.name} was cancelled`);
    if (vehicleId) {
      const [vehicle] = await rowsOf(tx, sql`select id, registration, status, default_driver_id from delivery_vehicles where id = ${vehicleId} limit 1`);
      if (!vehicle) throw new ValidationError({ vehicleId: ["Vehicle not found"] });
      if (vehicle.status === "retired") throw new ValidationError({ vehicleId: ["That vehicle is retired"] });
      if (vehicle.status === "maintenance") warnings.push(`${String(vehicle.registration)} is in maintenance`);
      if (!driverStaffId && vehicle.default_driver_id) driverStaffId = String(vehicle.default_driver_id);
    }
    if (driverStaffId) {
      const [driver] = await rowsOf(tx, sql`select id from staff where id = ${driverStaffId} limit 1`);
      if (!driver) throw new ValidationError({ driverStaffId: ["Not one of the staff"] });
    }
    if (vehicleId || driverStaffId) {
      const clashes = await rowsOf(
        tx,
        sql`select s.name, e.number, s.vehicle_id, s.driver_staff_id from ctr_event_sessions s join ctr_events e on e.id = s.event_id
            where s.id <> ${session.id} and s.serve_date = ${session.serveDate} and s.status = 'planned' and e.status not in ('cancelled', 'closed')
              and (${vehicleId ? sql`s.vehicle_id = ${vehicleId}` : sql`false`} or ${driverStaffId ? sql`s.driver_staff_id = ${driverStaffId}` : sql`false`})
            limit 10`,
      );
      for (const clash of clashes) {
        warnings.push(clash.vehicle_id === vehicleId && vehicleId ? `The vehicle also goes to ${String(clash.number)} ${String(clash.name)} that day` : `The driver also drives ${String(clash.number)} ${String(clash.name)} that day`);
      }
    }
    await tx.execute(sql`update ctr_event_sessions set vehicle_id = ${vehicleId}, driver_staff_id = ${driverStaffId}, depart_at = ${departAt} where id = ${session.id}`);
    await audit(
      actor.audit,
      { action: "UPDATE", resource: "cateringEquipment", resourceId: session.id, resourceName: `${event.number} · ${session.name}`, changes: { before: { vehicleId: session.vehicleId, driverStaffId: session.driverStaffId, departAt: session.departAt }, after: { step: "vehicle", vehicleId, driverStaffId, departAt: departAt?.toISOString() ?? null }, summary: `Vehicle and driver set for ${event.number} ${session.name}` } },
      { tx },
    );
    return session.id;
  });
  const { session } = await sessionFor(db, id, actor);
  return { session, warnings };
}
