import { and, asc, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, customerVehicles, fleetMaintenanceLogs, fleets, serviceReminders, vehicleLineLinks, vehicleModels, vehicleOdometerReadings, type OdometerSource, type ReminderStatus, type VehicleLineKind, type VehicleReturnReason } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { clean, failIf, idOrNotFound, identityKey, isDay, problemsBag, requireAny, shopToday, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { readAutoPartsSettings } from "@/lib/auto-parts/auto-parts-settings";
import { vehicleModelLabel } from "@/lib/auto-parts/fitment/fitment-rules";
import { nextServiceDue, paceOf, projectedKm } from "@/lib/auto-parts/service-reminders/service-schedule";

/**
 * BT P Auto Parts (D-777): a customer's vehicles (`customer_vehicles`), many per customer: registration, VIN/chassis,
 * engine number, the model and year, the odometer's readings (`vehicle_odometer_readings`, append-only; the vehicle keeps
 * the latest) and its service plan (every km / every days → the next due day and km, service-schedule.ts). A vehicle of a
 * fleet carries its `fleet_id` (the fleet is the same customer's).
 *
 * Who: `customers.view` reads (the till's `pos.access` too, to pick the vehicle on a sale); `customers.edit` writes (the
 * till's cashier adds a vehicle and a reading with `pos.access`, as it adds a customer). One active vehicle per
 * registration and per VIN, however typed (`identityKey`).
 */

export const READ_VEHICLES = ["customers.view", "pos.access"] as const;
export const WRITE_VEHICLES = ["customers.edit", "customers.create", "pos.access"] as const;

export interface CustomerVehicleInput {
  customerId: string;
  vehicleModelId?: string | null;
  registration?: string | null;
  vin?: string | null;
  engineNo?: string | null;
  modelYear?: number | null;
  colour?: string | null;
  label?: string | null;
  fleetId?: string | null;
  fleetUnitNo?: string | null;
  serviceEveryKm?: number | null;
  serviceEveryDays?: number | null;
  remindersOn?: boolean;
  note?: string | null;
}

export interface CustomerVehicleView {
  id: string;
  customer: { id: string; name: string; phone: string | null };
  vehicleModel: { id: string; label: string; make: string; model: string; yearFrom: number; yearTo: number | null } | null;
  registration: string | null;
  vin: string | null;
  engineNo: string | null;
  modelYear: number | null;
  colour: string | null;
  label: string | null;
  /** How the vehicle reads on a list: its label, else the registration, else the model. */
  title: string;
  fleet: { id: string; name: string } | null;
  fleetUnitNo: string | null;
  lastOdometerKm: number | null;
  lastOdometerOn: string | null;
  serviceEveryKm: number | null;
  serviceEveryDays: number | null;
  lastServiceOn: string | null;
  lastServiceKm: number | null;
  nextServiceOn: string | null;
  nextServiceKm: number | null;
  remindersOn: boolean;
  note: string | null;
  status: "active" | "archived";
  updatedAt: string;
}

const selection = {
  vehicle: customerVehicles,
  customerName: customers.name,
  customerPhone: customers.phone,
  model: vehicleModels,
  fleetName: fleets.name,
};

type JoinedRow = { vehicle: typeof customerVehicles.$inferSelect; customerName: string | null; customerPhone: string | null; model: typeof vehicleModels.$inferSelect | null; fleetName: string | null };

export function customerVehicleView(row: JoinedRow): CustomerVehicleView {
  const v = row.vehicle;
  const modelLabel = row.model ? vehicleModelLabel(row.model, { engine: false }) : null;
  return {
    id: v._id,
    customer: { id: v.customerId, name: row.customerName ?? "", phone: row.customerPhone ?? null },
    vehicleModel: row.model ? { id: row.model._id, label: modelLabel!, make: row.model.make, model: row.model.model, yearFrom: row.model.yearFrom, yearTo: row.model.yearTo ?? null } : null,
    registration: v.registration ?? null,
    vin: v.vin ?? null,
    engineNo: v.engineNo ?? null,
    modelYear: v.modelYear ?? null,
    colour: v.colour ?? null,
    label: v.label ?? null,
    title: v.label ?? v.registration ?? (row.model ? `${row.model.make} ${row.model.model}${v.modelYear ? ` ${v.modelYear}` : ""}` : (v.vin ?? "")),
    fleet: v.fleetId ? { id: v.fleetId, name: row.fleetName ?? "" } : null,
    fleetUnitNo: v.fleetUnitNo ?? null,
    lastOdometerKm: v.lastOdometerKm ?? null,
    lastOdometerOn: v.lastOdometerOn ?? null,
    serviceEveryKm: v.serviceEveryKm ?? null,
    serviceEveryDays: v.serviceEveryDays ?? null,
    lastServiceOn: v.lastServiceOn ?? null,
    lastServiceKm: v.lastServiceKm ?? null,
    nextServiceOn: v.nextServiceOn ?? null,
    nextServiceKm: v.nextServiceKm ?? null,
    remindersOn: v.remindersOn,
    note: v.note ?? null,
    status: v.status,
    updatedAt: v.updatedAt.toISOString(),
  };
}

function joined(executor: Executor = db) {
  return executor
    .select(selection)
    .from(customerVehicles)
    .leftJoin(customers, eq(customers._id, customerVehicles.customerId))
    .leftJoin(vehicleModels, eq(vehicleModels._id, customerVehicles.vehicleModelId))
    .leftJoin(fleets, eq(fleets._id, customerVehicles.fleetId));
}

export async function vehicleRow(id: string, executor: Executor = db): Promise<JoinedRow> {
  const [row] = await joined(executor).where(eq(customerVehicles._id, idOrNotFound(id, "Vehicle not found"))).limit(1);
  if (!row) throw new NotFoundError("Vehicle not found");
  return row as JoinedRow;
}

export interface CustomerVehicleQuery {
  customerId?: string;
  fleetId?: string;
  q?: string;
  status?: "active" | "archived";
  limit?: number;
}

export async function findCustomerVehicles(query: CustomerVehicleQuery, viewer: AutoPartsViewer): Promise<CustomerVehicleView[]> {
  requireAny(viewer, READ_VEHICLES);
  const where: SQL[] = [eq(customerVehicles.status, query.status ?? "active")];
  if (query.customerId) where.push(eq(customerVehicles.customerId, idOrNotFound(query.customerId, "Customer not found")));
  if (query.fleetId) where.push(eq(customerVehicles.fleetId, idOrNotFound(query.fleetId, "Fleet not found")));
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
    const keyLike = identityKey(q) ? `%${identityKey(q)}%` : null;
    where.push(
      or(
        ilike(customerVehicles.label, like),
        ilike(customers.name, like),
        ilike(customers.phone, like),
        ilike(customerVehicles.engineNo, like),
        keyLike ? ilike(customerVehicles.registrationKey, keyLike) : undefined,
        keyLike ? ilike(customerVehicles.vinKey, keyLike) : undefined,
      ) as SQL,
    );
  }
  const rows = await joined()
    .where(and(...where))
    .orderBy(asc(customers.name), asc(customerVehicles.createdAt))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 500));
  return (rows as JoinedRow[]).map(customerVehicleView);
}

export async function readCustomerVehicle(id: string, viewer: AutoPartsViewer): Promise<CustomerVehicleView> {
  requireAny(viewer, READ_VEHICLES);
  return customerVehicleView(await vehicleRow(id));
}

export function customerVehicleProblems(input: Partial<CustomerVehicleInput>, thisYear: number): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (typeof input.customerId !== "string" || !/^[0-9a-fA-F]{24}$/.test(input.customerId)) add("customerId", "Pick the customer");
  const registration = identityKey(input.registration);
  const vin = identityKey(input.vin);
  if (!registration && !vin && !clean(input.label)) add("registration", "Give the registration, the VIN/chassis or a name for the vehicle");
  if (clean(input.registration).length > 40) add("registration", "At most 40 characters");
  if (clean(input.vin).length > 40) add("vin", "At most 40 characters");
  if (clean(input.engineNo).length > 40) add("engineNo", "At most 40 characters");
  if (clean(input.colour).length > 40) add("colour", "At most 40 characters");
  if (clean(input.label).length > 80) add("label", "At most 80 characters");
  if (clean(input.fleetUnitNo).length > 40) add("fleetUnitNo", "At most 40 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  const year = input.modelYear;
  if (year !== undefined && year !== null && (!Number.isInteger(year) || year < 1900 || year > thisYear + 1)) add("modelYear", `A year from 1900 to ${thisYear + 1}`);
  const km = input.serviceEveryKm;
  if (km !== undefined && km !== null && (!Number.isInteger(km) || km < 1 || km > 1000000)) add("serviceEveryKm", "1 to 1,000,000 km");
  const days = input.serviceEveryDays;
  if (days !== undefined && days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) add("serviceEveryDays", "1 to 3,650 days");
  return problems;
}

async function checkRefs(tx: Tx, input: CustomerVehicleInput) {
  const { problems, add } = problemsBag();
  const customerId = input.customerId.toLowerCase();
  const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) add("customerId", "Customer not found");
  if (input.vehicleModelId) {
    const [model] = await tx.select({ id: vehicleModels._id, yearFrom: vehicleModels.yearFrom, yearTo: vehicleModels.yearTo }).from(vehicleModels).where(eq(vehicleModels._id, idOrNotFound(input.vehicleModelId, "Vehicle model not found"))).limit(1);
    if (!model) add("vehicleModelId", "Vehicle model not found");
    else if (input.modelYear != null && (input.modelYear < model.yearFrom || (model.yearTo != null && input.modelYear > model.yearTo))) {
      add("modelYear", model.yearTo == null ? `This model starts in ${model.yearFrom}` : `This model is from ${model.yearFrom} to ${model.yearTo}`);
    }
  }
  if (input.fleetId) {
    const [fleet] = await tx.select({ customerId: fleets.customerId, status: fleets.status }).from(fleets).where(eq(fleets._id, idOrNotFound(input.fleetId, "Fleet not found"))).limit(1);
    if (!fleet) add("fleetId", "Fleet not found");
    else if (fleet.customerId !== customerId) add("fleetId", "The fleet is another customer's");
  }
  failIf(problems);
}

/** Recompute and store a vehicle's next due (after its plan, a reading or a service changed). */
export async function refreshNextDue(tx: Executor, vehicleId: string): Promise<void> {
  const [vehicle] = await tx.select().from(customerVehicles).where(eq(customerVehicles._id, vehicleId)).limit(1);
  if (!vehicle) return;
  const settings = await readAutoPartsSettings(tx);
  const [first] = await tx
    .select({ readOn: vehicleOdometerReadings.readOn, readingKm: vehicleOdometerReadings.readingKm })
    .from(vehicleOdometerReadings)
    .where(eq(vehicleOdometerReadings.customerVehicleId, vehicleId))
    .orderBy(asc(vehicleOdometerReadings.readOn), asc(vehicleOdometerReadings.createdAt))
    .limit(1);
  const due = nextServiceDue({
    serviceEveryKm: vehicle.serviceEveryKm ?? settings.serviceEveryKm,
    serviceEveryDays: vehicle.serviceEveryDays ?? settings.serviceEveryDays,
    lastServiceOn: vehicle.lastServiceOn ?? null,
    lastServiceKm: vehicle.lastServiceKm ?? null,
    startOn: first?.readOn ?? vehicle.createdAt.toISOString().slice(0, 10),
    startKm: first?.readingKm ?? null,
  });
  await tx.update(customerVehicles).set({ nextServiceOn: due.nextServiceOn, nextServiceKm: due.nextServiceKm, updatedAt: new Date() }).where(eq(customerVehicles._id, vehicleId));
}

const DUPLICATES: Record<string, Record<string, string[]>> = {
  customer_vehicles_registration_key: { registration: ["Another active vehicle has this registration"] },
  customer_vehicles_vin_key: { vin: ["Another active vehicle has this VIN/chassis"] },
};

function duplicateOf(error: unknown): Record<string, string[]> | null {
  if (!isUniqueViolation(error)) return null;
  const text = String((error as { cause?: { constraint?: string }; constraint?: string })?.cause?.constraint ?? (error as { constraint?: string }).constraint ?? (error as Error).message ?? "");
  for (const [name, problems] of Object.entries(DUPLICATES)) if (text.includes(name)) return problems;
  return { registration: ["Another active vehicle has this registration or VIN"] };
}

/** Add a vehicle (`id` null) or change one. */
export async function saveCustomerVehicle(id: string | null, input: CustomerVehicleInput, viewer: AutoPartsViewer): Promise<CustomerVehicleView> {
  requireAny(viewer, WRITE_VEHICLES);
  const thisYear = Number((await shopToday()).slice(0, 4));
  failIf(customerVehicleProblems(input, thisYear));
  const values = {
    customerId: input.customerId.toLowerCase(),
    vehicleModelId: input.vehicleModelId ? input.vehicleModelId.toLowerCase() : null,
    registration: textOrNull(input.registration),
    registrationKey: identityKey(input.registration),
    vin: textOrNull(input.vin),
    vinKey: identityKey(input.vin),
    engineNo: textOrNull(input.engineNo),
    modelYear: input.modelYear ?? null,
    colour: textOrNull(input.colour),
    label: textOrNull(input.label),
    fleetId: input.fleetId ? input.fleetId.toLowerCase() : null,
    fleetUnitNo: textOrNull(input.fleetUnitNo),
    serviceEveryKm: input.serviceEveryKm ?? null,
    serviceEveryDays: input.serviceEveryDays ?? null,
    remindersOn: input.remindersOn ?? true,
    note: textOrNull(input.note),
  };
  try {
    const vehicleId = await withTransaction("autoParts.vehicles.save", async (tx) => {
      await checkRefs(tx, input);
      let rowId: string;
      if (!id) {
        rowId = newId();
        await tx.insert(customerVehicles).values({ _id: rowId, ...values });
      } else {
        rowId = idOrNotFound(id, "Vehicle not found");
        const [row] = await tx.update(customerVehicles).set({ ...values, updatedAt: new Date() }).where(eq(customerVehicles._id, rowId)).returning({ id: customerVehicles._id });
        if (!row) throw new NotFoundError("Vehicle not found");
      }
      await refreshNextDue(tx, rowId);
      return rowId;
    });
    return customerVehicleView(await vehicleRow(vehicleId));
  } catch (error) {
    const duplicate = duplicateOf(error);
    if (duplicate) throw new ValidationError(duplicate);
    throw error;
  }
}

export async function setCustomerVehicleStatus(id: string, status: "active" | "archived", viewer: AutoPartsViewer): Promise<CustomerVehicleView> {
  requireAny(viewer, ["customers.edit"]);
  try {
    const [row] = await db.update(customerVehicles).set({ status, updatedAt: new Date() }).where(eq(customerVehicles._id, idOrNotFound(id, "Vehicle not found"))).returning({ id: customerVehicles._id });
    if (!row) throw new NotFoundError("Vehicle not found");
  } catch (error) {
    const duplicate = duplicateOf(error);
    if (duplicate) throw new ValidationError(duplicate);
    throw error;
  }
  return readCustomerVehicle(id, viewer);
}

export interface OdometerInput {
  readingKm: number;
  readOn?: string;
  source?: OdometerSource;
  saleId?: string | null;
  note?: string | null;
}

/**
 * Record a reading on the caller's transaction. Refused: a day in the future, a km below a reading of an earlier day
 * (or above one of a later day). The vehicle keeps the latest reading by day; its next due is worked again.
 * A sale's reading is recorded once (a retry finds it).
 */
export async function recordOdometerIn(tx: Tx, vehicleId: string, input: OdometerInput, actorId: string | null, today: string): Promise<void> {
  const { problems, add } = problemsBag();
  const readOn = input.readOn ?? today;
  if (!Number.isInteger(input.readingKm) || input.readingKm < 0 || input.readingKm > 10_000_000) add("readingKm", "Km as a whole number");
  if (!isDay(readOn)) add("readOn", "A day as YYYY-MM-DD");
  else if (readOn > today) add("readOn", "Not a day in the future");
  if (clean(input.note).length > 300) add("note", "At most 300 characters");
  failIf(problems);
  if (input.saleId) {
    const [already] = await tx
      .select({ id: vehicleOdometerReadings._id })
      .from(vehicleOdometerReadings)
      .where(and(eq(vehicleOdometerReadings.customerVehicleId, vehicleId), eq(vehicleOdometerReadings.saleId, input.saleId)))
      .limit(1);
    if (already) return;
  }
  const [earlier] = await tx
    .select({ km: sql<number | null>`max(${vehicleOdometerReadings.readingKm})` })
    .from(vehicleOdometerReadings)
    .where(and(eq(vehicleOdometerReadings.customerVehicleId, vehicleId), sql`${vehicleOdometerReadings.readOn} < ${readOn}`));
  if (earlier?.km !== null && earlier?.km !== undefined && input.readingKm < Number(earlier.km)) {
    throw new ValidationError({ readingKm: [`Below an earlier reading (${Number(earlier.km).toLocaleString("en-US")} km)`] });
  }
  const [later] = await tx
    .select({ km: sql<number | null>`min(${vehicleOdometerReadings.readingKm})` })
    .from(vehicleOdometerReadings)
    .where(and(eq(vehicleOdometerReadings.customerVehicleId, vehicleId), sql`${vehicleOdometerReadings.readOn} > ${readOn}`));
  if (later?.km !== null && later?.km !== undefined && input.readingKm > Number(later.km)) {
    throw new ValidationError({ readingKm: [`Above a later reading (${Number(later.km).toLocaleString("en-US")} km)`] });
  }
  await tx.insert(vehicleOdometerReadings).values({
    _id: newId(),
    customerVehicleId: vehicleId,
    readingKm: input.readingKm,
    readOn,
    source: input.source ?? "manual",
    saleId: input.saleId ?? null,
    note: textOrNull(input.note),
    recordedBy: actorId,
  });
  const [latest] = await tx
    .select({ readingKm: vehicleOdometerReadings.readingKm, readOn: vehicleOdometerReadings.readOn })
    .from(vehicleOdometerReadings)
    .where(eq(vehicleOdometerReadings.customerVehicleId, vehicleId))
    .orderBy(desc(vehicleOdometerReadings.readOn), desc(vehicleOdometerReadings.readingKm))
    .limit(1);
  await tx
    .update(customerVehicles)
    .set({ lastOdometerKm: latest?.readingKm ?? null, lastOdometerOn: latest?.readOn ?? null, updatedAt: new Date() })
    .where(eq(customerVehicles._id, vehicleId));
  await refreshNextDue(tx, vehicleId);
}

export async function recordOdometer(id: string, input: OdometerInput, viewer: AutoPartsViewer): Promise<CustomerVehicleView> {
  requireAny(viewer, WRITE_VEHICLES);
  const vehicleId = idOrNotFound(id, "Vehicle not found");
  const today = await shopToday();
  await withTransaction("autoParts.vehicles.odometer", async (tx) => {
    const [vehicle] = await tx.select({ id: customerVehicles._id }).from(customerVehicles).where(eq(customerVehicles._id, vehicleId)).for("update").limit(1);
    if (!vehicle) throw new NotFoundError("Vehicle not found");
    await recordOdometerIn(tx, vehicleId, { ...input, source: input.source === "sale" ? "manual" : (input.source ?? "manual") }, viewer.userId, today);
  });
  return readCustomerVehicle(vehicleId, viewer);
}

/** The vehicle was serviced: the plan starts again from this day and km (and the reading is recorded). */
export async function recordService(id: string, input: { doneOn?: string; km?: number | null; note?: string | null }, viewer: AutoPartsViewer): Promise<CustomerVehicleView> {
  requireAny(viewer, WRITE_VEHICLES);
  const vehicleId = idOrNotFound(id, "Vehicle not found");
  const today = await shopToday();
  const doneOn = input.doneOn ?? today;
  const { problems, add } = problemsBag();
  if (!isDay(doneOn)) add("doneOn", "A day as YYYY-MM-DD");
  else if (doneOn > today) add("doneOn", "Not a day in the future");
  if (input.km !== undefined && input.km !== null && (!Number.isInteger(input.km) || input.km < 0)) add("km", "Km as a whole number");
  failIf(problems);
  await withTransaction("autoParts.vehicles.service", async (tx) => {
    const [vehicle] = await tx.select({ id: customerVehicles._id }).from(customerVehicles).where(eq(customerVehicles._id, vehicleId)).for("update").limit(1);
    if (!vehicle) throw new NotFoundError("Vehicle not found");
    if (typeof input.km === "number") await recordOdometerIn(tx, vehicleId, { readingKm: input.km, readOn: doneOn, source: "service", note: input.note ?? null }, viewer.userId, today);
    await tx.update(customerVehicles).set({ lastServiceOn: doneOn, lastServiceKm: input.km ?? null, updatedAt: new Date() }).where(eq(customerVehicles._id, vehicleId));
    await refreshNextDue(tx, vehicleId);
  });
  return readCustomerVehicle(vehicleId, viewer);
}

export interface VehicleHistory {
  vehicle: CustomerVehicleView;
  readings: Array<{ id: string; readingKm: number; readOn: string; source: string; note: string | null }>;
  /** Km a day from its readings; null when they span less than a day. */
  pace: number | null;
  projectedKmToday: number | null;
  lines: Array<{ kind: VehicleLineKind; documentId: string; documentNumber: string | null; itemName: string | null; qty: number | null; amount: number | null; returnReason: VehicleReturnReason | null; odometerKm: number | null; at: string }>;
  reminders: Array<{ id: string; dueOn: string | null; dueKm: number | null; trigger: "date" | "km"; status: ReminderStatus; sentAt: string | null; skipReason: string | null }>;
  maintenance: Array<{ id: string; doneOn: string; odometerKm: number | null; cost: number | null; note: string | null }>;
  /** What was bought for it less what came back, and the maintenance cost recorded. */
  spentTotal: number;
}

/** A vehicle's purchase history, readings, reminders and maintenance (newest first). */
export async function vehicleHistory(id: string, viewer: AutoPartsViewer): Promise<VehicleHistory> {
  requireAny(viewer, ["customers.view", "sales.view"]);
  const vehicle = customerVehicleView(await vehicleRow(id));
  const [readings, lines, reminders, maintenance, settings, today] = await Promise.all([
    db.select().from(vehicleOdometerReadings).where(eq(vehicleOdometerReadings.customerVehicleId, vehicle.id)).orderBy(desc(vehicleOdometerReadings.readOn), desc(vehicleOdometerReadings.createdAt)).limit(200),
    db.select().from(vehicleLineLinks).where(eq(vehicleLineLinks.customerVehicleId, vehicle.id)).orderBy(desc(vehicleLineLinks.createdAt)).limit(500),
    db.select().from(serviceReminders).where(eq(serviceReminders.customerVehicleId, vehicle.id)).orderBy(desc(serviceReminders.createdAt)).limit(50),
    db.select().from(fleetMaintenanceLogs).where(eq(fleetMaintenanceLogs.customerVehicleId, vehicle.id)).orderBy(desc(fleetMaintenanceLogs.doneOn)).limit(200),
    readAutoPartsSettings(),
    shopToday(),
  ]);
  const pace = paceOf(readings.map((row) => ({ readOn: row.readOn, readingKm: row.readingKm })));
  const bought = lines.reduce((sum, row) => sum + (row.docKind === "sale" ? Number(row.amount ?? 0) : row.docKind === "return" ? -Number(row.amount ?? 0) : 0), 0);
  const upkeep = maintenance.reduce((sum, row) => sum + Number(row.cost ?? 0), 0);
  return {
    vehicle,
    readings: readings.map((row) => ({ id: row._id, readingKm: row.readingKm, readOn: row.readOn, source: row.source, note: row.note ?? null })),
    pace,
    projectedKmToday: projectedKm({ km: vehicle.lastOdometerKm, on: vehicle.lastOdometerOn }, pace ?? settings.kmPerDay, today),
    lines: lines.map((row) => ({
      kind: row.docKind,
      documentId: row.documentId,
      documentNumber: row.documentNumber ?? null,
      itemName: row.itemName ?? null,
      qty: row.qty === null ? null : Number(row.qty),
      amount: row.amount === null ? null : Number(row.amount),
      returnReason: row.returnReason ?? null,
      odometerKm: row.odometerKm ?? null,
      at: row.createdAt.toISOString(),
    })),
    reminders: reminders.map((row) => ({ id: row._id, dueOn: row.dueOn ?? null, dueKm: row.dueKm ?? null, trigger: row.trigger, status: row.status, sentAt: row.sentAt?.toISOString() ?? null, skipReason: row.skipReason ?? null })),
    maintenance: maintenance.map((row) => ({ id: row._id, doneOn: row.doneOn, odometerKm: row.odometerKm ?? null, cost: row.cost === null ? null : Number(row.cost), note: row.note ?? null })),
    spentTotal: Math.round((bought + upkeep) * 10000) / 10000,
  };
}
