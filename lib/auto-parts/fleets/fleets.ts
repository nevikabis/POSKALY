import { and, asc, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, customerVehicles, fleetMaintenanceLogs, fleetMaintenancePlans, fleets, vehicleLineLinks } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { addDays, clean, daysBetween, failIf, idOrNotFound, isDay, problemsBag, requireAny, shopToday, textOrNull, type AutoPartsViewer } from "@/lib/auto-parts/auto-parts-access";
import { recordOdometerIn } from "@/lib/auto-parts/customer-vehicles/customer-vehicles";
import { tradeTypeLabel, tradeTypesOn } from "@/lib/customers/trade-types";
import { tillTradeView, type TillTradeView } from "@/lib/hardware/trade-customers";

/**
 * BT P Auto Parts (D-777): a company customer as a fleet (`fleets`, one per customer), its vehicles (the customer's vehicles
 * with `fleet_id`), a maintenance schedule (`fleet_maintenance_plans`: a task every km and/or every days, for one vehicle or
 * every vehicle of the fleet), what was done (`fleet_maintenance_logs`, append-only, with its cost and the odometer) and the
 * cost per vehicle in a period: the parts sold for it (sale lines linked to it, less returns) plus the maintenance cost.
 * `customers.view` reads, `customers.edit` writes.
 */

const READ = ["customers.view"] as const;
const WRITE = ["customers.edit"] as const;
const round4 = (value: number) => Math.round(value * 10000) / 10000;

export interface FleetInput {
  customerId: string;
  name: string;
  contactName?: string | null;
  contactPhone?: string | null;
  note?: string | null;
}

export interface FleetView {
  id: string;
  customer: { id: string; name: string };
  name: string;
  contactName: string | null;
  contactPhone: string | null;
  note: string | null;
  status: "active" | "archived";
  vehicleCount: number;
  updatedAt: string;
  /** BT HP2 (D-750): the company's trade type (Fleet, Taxi, Insurance…) and its label; null: none. */
  tradeType: string | null;
  tradeTypeLabel: string | null;
}

export async function findFleets(query: { status?: "active" | "archived" }, viewer: AutoPartsViewer): Promise<FleetView[]> {
  requireAny(viewer, READ);
  const rows = await db
    .select({ fleet: fleets, customerName: customers.name, tradeType: customers.tradeType })
    .from(fleets)
    .leftJoin(customers, eq(customers._id, fleets.customerId))
    .where(eq(fleets.status, query.status ?? "active"))
    .orderBy(asc(fleets.name));
  const ids = rows.map((row) => row.fleet._id);
  const vehicles = ids.length ? await db.select({ fleetId: customerVehicles.fleetId }).from(customerVehicles).where(and(inArray(customerVehicles.fleetId, ids), eq(customerVehicles.status, "active"))) : [];
  const counts = new Map<string, number>();
  for (const row of vehicles) if (row.fleetId) counts.set(row.fleetId, (counts.get(row.fleetId) ?? 0) + 1);
  return rows.map((row) => fleetView(row.fleet, row.customerName, counts.get(row.fleet._id) ?? 0, row.tradeType));
}

function fleetView(row: typeof fleets.$inferSelect, customerName: string | null, vehicleCount: number, tradeType: string | null = null): FleetView {
  return {
    id: row._id,
    customer: { id: row.customerId, name: customerName ?? "" },
    name: row.name,
    contactName: row.contactName ?? null,
    contactPhone: row.contactPhone ?? null,
    note: row.note ?? null,
    status: row.status,
    vehicleCount,
    updatedAt: row.updatedAt.toISOString(),
    tradeType: tradeType ?? null,
    tradeTypeLabel: tradeType ? tradeTypeLabel(tradeType) : null,
  };
}

export async function saveFleet(id: string | null, input: FleetInput, viewer: AutoPartsViewer): Promise<FleetView> {
  requireAny(viewer, WRITE);
  const { problems, add } = problemsBag();
  if (typeof input.customerId !== "string" || !/^[0-9a-fA-F]{24}$/.test(input.customerId)) add("customerId", "Pick the company customer");
  if (!clean(input.name)) add("name", "Name the fleet");
  else if (clean(input.name).length > 200) add("name", "At most 200 characters");
  if (clean(input.contactName).length > 200) add("contactName", "At most 200 characters");
  if (clean(input.contactPhone).length > 40) add("contactPhone", "At most 40 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  failIf(problems);
  const customerId = input.customerId.toLowerCase();
  const [customer] = await db.select({ id: customers._id, name: customers.name, tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  // BT HP2 (D-750): a company made a fleet without a trade type becomes a Fleet customer (its terms read by the price list
  // and the floor policy), while trade types are on; a trade the shop gave it (Taxi, Insurance) is kept.
  if (!id && !customer.tradeType && (await tradeTypesOn())) await db.update(customers).set({ tradeType: "fleet", updatedAt: new Date() }).where(eq(customers._id, customerId));
  const values = { customerId, name: clean(input.name), contactName: textOrNull(input.contactName), contactPhone: textOrNull(input.contactPhone), note: textOrNull(input.note) };
  try {
    const fleetId = id ? idOrNotFound(id, "Fleet not found") : newId();
    if (id) {
      const [row] = await db.update(fleets).set({ ...values, updatedAt: new Date() }).where(eq(fleets._id, fleetId)).returning({ id: fleets._id });
      if (!row) throw new NotFoundError("Fleet not found");
    } else {
      await db.insert(fleets).values({ _id: fleetId, ...values });
    }
    return (await readFleet(fleetId, viewer)).fleet;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ customerId: ["This customer is a fleet already"] });
    throw error;
  }
}

export async function setFleetStatus(id: string, status: "active" | "archived", viewer: AutoPartsViewer): Promise<FleetView> {
  requireAny(viewer, WRITE);
  const [row] = await db.update(fleets).set({ status, updatedAt: new Date() }).where(eq(fleets._id, idOrNotFound(id, "Fleet not found"))).returning({ id: fleets._id });
  if (!row) throw new NotFoundError("Fleet not found");
  return (await readFleet(row.id, viewer)).fleet;
}

export interface PlanInput {
  customerVehicleId?: string | null;
  task: string;
  everyKm?: number | null;
  everyDays?: number | null;
  note?: string | null;
}

export interface ScheduleRow {
  planId: string;
  task: string;
  customerVehicleId: string;
  vehicle: string;
  everyKm: number | null;
  everyDays: number | null;
  lastDoneOn: string | null;
  lastDoneKm: number | null;
  nextDueOn: string | null;
  nextDueKm: number | null;
  /** `overdue` (past its day or km), `soon` (within 7 days or 10% of its km), `ok`. */
  state: "overdue" | "soon" | "ok";
}

export interface FleetDetail {
  fleet: FleetView;
  vehicles: Array<{ id: string; title: string; registration: string | null; fleetUnitNo: string | null; lastOdometerKm: number | null; lastOdometerOn: string | null }>;
  plans: Array<{ id: string; task: string; customerVehicleId: string | null; everyKm: number | null; everyDays: number | null; note: string | null; status: "active" | "archived" }>;
  schedule: ScheduleRow[];
  /** BT HP2 (D-750): what the company's trade type gives the fleet: its price list, credit and the price floor policy. */
  trade: TillTradeView | null;
}

export async function readFleet(id: string, viewer: AutoPartsViewer): Promise<FleetDetail> {
  requireAny(viewer, READ);
  const fleetId = idOrNotFound(id, "Fleet not found");
  const [row] = await db.select({ fleet: fleets, customerName: customers.name, tradeType: customers.tradeType }).from(fleets).leftJoin(customers, eq(customers._id, fleets.customerId)).where(eq(fleets._id, fleetId)).limit(1);
  if (!row) throw new NotFoundError("Fleet not found");
  const vehicles = await db.select().from(customerVehicles).where(and(eq(customerVehicles.fleetId, fleetId), eq(customerVehicles.status, "active"))).orderBy(asc(customerVehicles.fleetUnitNo), asc(customerVehicles.createdAt));
  const plans = await db.select().from(fleetMaintenancePlans).where(eq(fleetMaintenancePlans.fleetId, fleetId)).orderBy(asc(fleetMaintenancePlans.task));
  const planIds = plans.map((plan) => plan._id);
  const logs = planIds.length ? await db.select().from(fleetMaintenanceLogs).where(inArray(fleetMaintenanceLogs.planId, planIds)).orderBy(desc(fleetMaintenanceLogs.doneOn)) : [];
  const today = await shopToday();
  const titleOf = (vehicle: typeof customerVehicles.$inferSelect) => vehicle.label ?? vehicle.registration ?? vehicle.fleetUnitNo ?? vehicle.vin ?? vehicle._id;
  const schedule: ScheduleRow[] = [];
  for (const plan of plans.filter((entry) => entry.status === "active")) {
    const targets = plan.customerVehicleId ? vehicles.filter((vehicle) => vehicle._id === plan.customerVehicleId) : vehicles;
    for (const vehicle of targets) {
      const last = logs.find((log) => log.planId === plan._id && log.customerVehicleId === vehicle._id);
      const fromDay = last?.doneOn ?? vehicle.createdAt.toISOString().slice(0, 10);
      const fromKm = last?.odometerKm ?? null;
      const nextDueOn = plan.everyDays ? addDays(fromDay, plan.everyDays) : null;
      const nextDueKm = plan.everyKm && fromKm !== null ? fromKm + plan.everyKm : null;
      const km = vehicle.lastOdometerKm ?? null;
      const overdue = (nextDueOn !== null && nextDueOn < today) || (nextDueKm !== null && km !== null && km >= nextDueKm);
      const soon = (nextDueOn !== null && daysBetween(today, nextDueOn) <= 7) || (nextDueKm !== null && km !== null && plan.everyKm !== null && nextDueKm - km <= plan.everyKm * 0.1);
      schedule.push({
        planId: plan._id,
        task: plan.task,
        customerVehicleId: vehicle._id,
        vehicle: titleOf(vehicle),
        everyKm: plan.everyKm ?? null,
        everyDays: plan.everyDays ?? null,
        lastDoneOn: last?.doneOn ?? null,
        lastDoneKm: last?.odometerKm ?? null,
        nextDueOn,
        nextDueKm,
        state: overdue ? "overdue" : soon ? "soon" : "ok",
      });
    }
  }
  const order = { overdue: 0, soon: 1, ok: 2 } as const;
  schedule.sort((a, b) => order[a.state] - order[b.state] || (a.nextDueOn ?? "9999").localeCompare(b.nextDueOn ?? "9999"));
  return {
    fleet: fleetView(row.fleet, row.customerName, vehicles.length, row.tradeType),
    vehicles: vehicles.map((vehicle) => ({ id: vehicle._id, title: titleOf(vehicle), registration: vehicle.registration ?? null, fleetUnitNo: vehicle.fleetUnitNo ?? null, lastOdometerKm: vehicle.lastOdometerKm ?? null, lastOdometerOn: vehicle.lastOdometerOn ?? null })),
    plans: plans.map((plan) => ({ id: plan._id, task: plan.task, customerVehicleId: plan.customerVehicleId ?? null, everyKm: plan.everyKm ?? null, everyDays: plan.everyDays ?? null, note: plan.note ?? null, status: plan.status })),
    schedule,
    trade: row.tradeType ? await tillTradeView(row.fleet.customerId) : null,
  };
}

function planProblems(input: PlanInput) {
  const { problems, add } = problemsBag();
  if (!clean(input.task)) add("task", "Say the task (oil change, brake check, …)");
  else if (clean(input.task).length > 200) add("task", "At most 200 characters");
  const km = input.everyKm;
  const days = input.everyDays;
  if ((km === undefined || km === null) && (days === undefined || days === null)) add("everyKm", "Every so many km, days, or both");
  if (km !== undefined && km !== null && (!Number.isInteger(km) || km < 1 || km > 1000000)) add("everyKm", "1 to 1,000,000 km");
  if (days !== undefined && days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) add("everyDays", "1 to 3,650 days");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  return problems;
}

export async function saveMaintenancePlan(fleetId: string, planId: string | null, input: PlanInput, viewer: AutoPartsViewer): Promise<FleetDetail> {
  requireAny(viewer, WRITE);
  failIf(planProblems(input));
  const id = idOrNotFound(fleetId, "Fleet not found");
  const [fleet] = await db.select({ id: fleets._id }).from(fleets).where(eq(fleets._id, id)).limit(1);
  if (!fleet) throw new NotFoundError("Fleet not found");
  let vehicleId: string | null = null;
  if (input.customerVehicleId) {
    const [vehicle] = await db.select({ id: customerVehicles._id, fleetId: customerVehicles.fleetId }).from(customerVehicles).where(eq(customerVehicles._id, idOrNotFound(input.customerVehicleId, "Vehicle not found"))).limit(1);
    if (!vehicle || vehicle.fleetId !== id) throw new ValidationError({ customerVehicleId: ["The vehicle is not in this fleet"] });
    vehicleId = vehicle.id;
  }
  const values = { customerVehicleId: vehicleId, task: clean(input.task), everyKm: input.everyKm ?? null, everyDays: input.everyDays ?? null, note: textOrNull(input.note) };
  if (planId) {
    const [row] = await db
      .update(fleetMaintenancePlans)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(fleetMaintenancePlans._id, idOrNotFound(planId, "Plan not found")), eq(fleetMaintenancePlans.fleetId, id)))
      .returning({ id: fleetMaintenancePlans._id });
    if (!row) throw new NotFoundError("Plan not found");
  } else {
    await db.insert(fleetMaintenancePlans).values({ _id: newId(), fleetId: id, ...values });
  }
  return readFleet(id, viewer);
}

export async function setMaintenancePlanStatus(planId: string, status: "active" | "archived", viewer: AutoPartsViewer): Promise<FleetDetail> {
  requireAny(viewer, WRITE);
  const [row] = await db.update(fleetMaintenancePlans).set({ status, updatedAt: new Date() }).where(eq(fleetMaintenancePlans._id, idOrNotFound(planId, "Plan not found"))).returning({ fleetId: fleetMaintenancePlans.fleetId });
  if (!row) throw new NotFoundError("Plan not found");
  return readFleet(row.fleetId, viewer);
}

/** A task done on a vehicle: logged with its cost; the odometer read is recorded on the vehicle. */
export async function recordMaintenance(planId: string, input: { customerVehicleId: string; doneOn?: string; odometerKm?: number | null; cost?: number | null; saleId?: string | null; note?: string | null }, viewer: AutoPartsViewer): Promise<FleetDetail> {
  requireAny(viewer, WRITE);
  const today = await shopToday();
  const doneOn = input.doneOn ?? today;
  const { problems, add } = problemsBag();
  if (!isDay(doneOn)) add("doneOn", "A day as YYYY-MM-DD");
  else if (doneOn > today) add("doneOn", "Not a day in the future");
  if (input.odometerKm !== undefined && input.odometerKm !== null && (!Number.isInteger(input.odometerKm) || input.odometerKm < 0)) add("odometerKm", "Km as a whole number");
  if (input.cost !== undefined && input.cost !== null && (typeof input.cost !== "number" || !Number.isFinite(input.cost) || input.cost < 0)) add("cost", "0 or more");
  if (clean(input.note).length > 300) add("note", "At most 300 characters");
  failIf(problems);
  const fleetId = await withTransaction("autoParts.fleets.maintenance", async (tx) => {
    const [plan] = await tx.select().from(fleetMaintenancePlans).where(eq(fleetMaintenancePlans._id, idOrNotFound(planId, "Plan not found"))).limit(1);
    if (!plan) throw new NotFoundError("Plan not found");
    const [vehicle] = await tx.select({ id: customerVehicles._id, fleetId: customerVehicles.fleetId }).from(customerVehicles).where(eq(customerVehicles._id, idOrNotFound(input.customerVehicleId, "Vehicle not found"))).for("update").limit(1);
    if (!vehicle || vehicle.fleetId !== plan.fleetId || (plan.customerVehicleId && plan.customerVehicleId !== vehicle.id)) throw new ValidationError({ customerVehicleId: ["The plan is not for this vehicle"] });
    if (typeof input.odometerKm === "number") await recordOdometerIn(tx, vehicle.id, { readingKm: input.odometerKm, readOn: doneOn, source: "service", note: plan.task }, viewer.userId, today);
    await tx.insert(fleetMaintenanceLogs).values({
      _id: newId(),
      planId: plan._id,
      customerVehicleId: vehicle.id,
      doneOn,
      odometerKm: input.odometerKm ?? null,
      cost: input.cost === undefined || input.cost === null ? null : round4(input.cost),
      saleId: input.saleId ? idOrNotFound(input.saleId, "Sale not found") : null,
      note: textOrNull(input.note),
      recordedBy: viewer.userId,
    });
    return plan.fleetId;
  });
  return readFleet(fleetId, viewer);
}

export interface FleetCostRow {
  customerVehicleId: string;
  vehicle: string;
  partsAmount: number;
  returnsAmount: number;
  maintenanceCost: number;
  total: number;
  lines: number;
  tasks: number;
}

/** Cost per vehicle of a fleet in a period (`from` inclusive, `to` exclusive). */
export async function fleetCost(id: string, query: { from: string; to: string }, viewer: AutoPartsViewer): Promise<{ rows: FleetCostRow[]; total: number }> {
  requireAny(viewer, ["customers.view", "sales.view"]);
  const { problems, add } = problemsBag();
  if (!isDay(query.from)) add("from", "A day as YYYY-MM-DD");
  if (!isDay(query.to)) add("to", "A day as YYYY-MM-DD");
  failIf(problems);
  const detail = await readFleet(id, viewer);
  const ids = detail.vehicles.map((vehicle) => vehicle.id);
  if (ids.length === 0) return { rows: [], total: 0 };
  const from = new Date(`${query.from}T00:00:00Z`);
  const to = new Date(`${query.to}T00:00:00Z`);
  const links = await db
    .select({ vehicleId: vehicleLineLinks.customerVehicleId, kind: vehicleLineLinks.docKind, amount: vehicleLineLinks.amount })
    .from(vehicleLineLinks)
    .where(and(inArray(vehicleLineLinks.customerVehicleId, ids), gte(vehicleLineLinks.createdAt, from), lt(vehicleLineLinks.createdAt, to)));
  const logs = await db
    .select({ vehicleId: fleetMaintenanceLogs.customerVehicleId, cost: fleetMaintenanceLogs.cost })
    .from(fleetMaintenanceLogs)
    .where(and(inArray(fleetMaintenanceLogs.customerVehicleId, ids), gte(fleetMaintenanceLogs.doneOn, query.from), lt(fleetMaintenanceLogs.doneOn, query.to)));
  const rows = new Map<string, FleetCostRow>(detail.vehicles.map((vehicle) => [vehicle.id, { customerVehicleId: vehicle.id, vehicle: vehicle.title, partsAmount: 0, returnsAmount: 0, maintenanceCost: 0, total: 0, lines: 0, tasks: 0 }]));
  for (const link of links) {
    const row = rows.get(link.vehicleId ?? "");
    if (!row) continue;
    if (link.kind === "return") row.returnsAmount += Number(link.amount ?? 0);
    else row.partsAmount += Number(link.amount ?? 0);
    row.lines += 1;
  }
  for (const log of logs) {
    const row = rows.get(log.vehicleId);
    if (!row) continue;
    row.maintenanceCost += Number(log.cost ?? 0);
    row.tasks += 1;
  }
  const out = [...rows.values()].map((row) => ({ ...row, partsAmount: round4(row.partsAmount), returnsAmount: round4(row.returnsAmount), maintenanceCost: round4(row.maintenanceCost), total: round4(row.partsAmount - row.returnsAmount + row.maintenanceCost) }));
  out.sort((a, b) => b.total - a.total);
  return { rows: out, total: round4(out.reduce((sum, row) => sum + row.total, 0)) };
}
