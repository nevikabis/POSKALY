import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, table, idRef, money, qty, rate, timestamps } from "../columns";
import { products } from "./catalog";
import { customers } from "./parties";
import { sales } from "./sales";

/**
 * BT P Auto Parts (D-777; docs/business-types/10-auto-parts.md). Three type-only features (F1, D-751), an auto parts
 * shop's alone: `autoparts.vehicles` (the vehicle master, fitment, customer vehicles, odometer and service reminders,
 * diagrams, the vehicle on sale/return/service lines and the wrong-fit demand), `autoparts.cores` (core deposits) and
 * `autoparts.fleets` (a company customer's fleet, its maintenance and cost).
 *
 * - `vehicle_models`: the shop's vehicle master: type, make, model, a year range, engine, cc, fuel. One active row per
 *   make + model + first year + engine (any case). Archived, never deleted.
 * - `part_fitments`: a part (product) fits a vehicle model, from a source (manual, catalogue, supplier, OEM, feedback),
 *   verified or not. One row per pair; removed is `void` (added again: active again).
 * - `customer_vehicles`: a customer's vehicles (many per customer): registration, VIN/chassis, engine number, the model and
 *   year, the last odometer reading and the service plan (every km / every days → the next due day and km). A fleet's
 *   vehicles are a fleet customer's vehicles (`fleet_id`). One active vehicle per registration and per VIN.
 * - `vehicle_odometer_readings`: every reading of a customer vehicle (append-only); the vehicle keeps the latest.
 * - `vehicle_line_links`: the vehicle chosen on a sale line, a return line (with the return's reason: `wrong_fit`, …) or a
 *   service job: a customer vehicle, a vehicle model, or both. One per line. The purchase history per vehicle and the
 *   wrong-fit demand by make, model and year read it.
 * - `service_reminders`: one per vehicle per due point (`due_key`): the reminder job never sends twice for the same due.
 * - `core_charge_rules`: a part sold with a core (the old part to bring back): the deposit per unit and the days to return.
 * - `core_deposits`: the deposit charged on a sale line of such a part: a liability until the core comes back (refund) or
 *   the deadline passes (forfeit). One per sale line. `core_deposit_events` is its append-only ledger (charge, refund,
 *   forfeit), each event posted once by the accounting job (`core_deposit:<event>`).
 * - `fleets`: a company customer as a fleet; `fleet_maintenance_plans` its schedule (every km / every days, for one
 *   vehicle or all); `fleet_maintenance_logs` what was done (append-only).
 * - `part_diagrams` and `part_diagram_hotspots`: an exploded diagram image with numbered hotspots (x, y in percent of the
 *   image) that point at parts. A hotspot replaced is `void`.
 * - `auto_parts_settings`: one row per shop (absent: the defaults in core).
 */

export const VEHICLE_TYPES = ["motorcycle", "scooter", "car", "suv", "microbus", "pickup", "truck", "bus", "cng", "tractor", "other"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
export const VEHICLE_FUELS = ["petrol", "octane", "diesel", "cng", "lpg", "hybrid", "electric", "other"] as const;
export type VehicleFuel = (typeof VEHICLE_FUELS)[number];
export const FITMENT_SOURCES = ["manual", "catalogue", "supplier", "oem", "feedback"] as const;
export type FitmentSource = (typeof FITMENT_SOURCES)[number];
export const FITMENT_VERIFICATIONS = ["unverified", "verified"] as const;
export type FitmentVerification = (typeof FITMENT_VERIFICATIONS)[number];
export const ODOMETER_SOURCES = ["manual", "sale", "service", "return"] as const;
export type OdometerSource = (typeof ODOMETER_SOURCES)[number];
export const VEHICLE_LINE_KINDS = ["sale", "return", "service_job"] as const;
export type VehicleLineKind = (typeof VEHICLE_LINE_KINDS)[number];
export const VEHICLE_RETURN_REASONS = ["wrong_fit", "defective", "not_needed", "other"] as const;
export type VehicleReturnReason = (typeof VEHICLE_RETURN_REASONS)[number];
export const REMINDER_TRIGGERS = ["date", "km"] as const;
export type ReminderTrigger = (typeof REMINDER_TRIGGERS)[number];
export const REMINDER_STATUSES = ["queued", "sent", "skipped", "failed"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];
export const CORE_DEPOSIT_STATUSES = ["outstanding", "returned", "forfeited", "void"] as const;
export type CoreDepositStatus = (typeof CORE_DEPOSIT_STATUSES)[number];
export const CORE_DEPOSIT_EVENT_KINDS = ["charge", "refund", "forfeit"] as const;
export type CoreDepositEventKind = (typeof CORE_DEPOSIT_EVENT_KINDS)[number];
export const AUTO_PARTS_ROW_STATUSES = ["active", "archived"] as const;
export type AutoPartsRowStatus = (typeof AUTO_PARTS_ROW_STATUSES)[number];
export const AUTO_PARTS_LINK_STATUSES = ["active", "void"] as const;
export type AutoPartsLinkStatus = (typeof AUTO_PARTS_LINK_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
const nullOrOneOf = (column: unknown, values: readonly string[]) => sql`${column} is null or ${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const vehicleModels = table(
  "vehicle_models",
  {
    _id: idPk(),
    vehicleType: text().$type<VehicleType>().notNull(),
    make: varchar({ length: 80 }).notNull(),
    model: varchar({ length: 120 }).notNull(),
    yearFrom: smallint().notNull(),
    /** Null: still made. */
    yearTo: smallint(),
    engine: varchar({ length: 80 }),
    engineCc: integer(),
    fuel: text().$type<VehicleFuel>(),
    note: varchar({ length: 500 }),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("vehicle_models_type_check", oneOf(t.vehicleType, VEHICLE_TYPES)),
    check("vehicle_models_fuel_check", nullOrOneOf(t.fuel, VEHICLE_FUELS)),
    check("vehicle_models_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    check("vehicle_models_years_check", sql`${t.yearFrom} between 1900 and 2100 and (${t.yearTo} is null or ${t.yearTo} between ${t.yearFrom} and 2100)`),
    check("vehicle_models_cc_check", sql`${t.engineCc} is null or ${t.engineCc} between 1 and 30000`),
    uniqueIndex("vehicle_models_identity_key")
      .on(sql`lower(${t.make})`, sql`lower(${t.model})`, t.yearFrom, sql`coalesce(lower(${t.engine}), '')`)
      .where(sql`${t.status} = 'active'`),
    index("vehicle_models_make_idx").on(sql`lower(${t.make})`, sql`lower(${t.model})`),
  ],
);

export const partFitments = table(
  "part_fitments",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    vehicleModelId: idRef().notNull(),
    source: text().$type<FitmentSource>().notNull().default("manual"),
    verification: text().$type<FitmentVerification>().notNull().default("unverified"),
    verifiedBy: idRef(),
    verifiedAt: at(),
    /** Where on the vehicle ("front", "rear left"), as the counter says it. */
    position: varchar({ length: 60 }),
    note: varchar({ length: 300 }),
    status: text().$type<AutoPartsLinkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("part_fitments_source_check", oneOf(t.source, FITMENT_SOURCES)),
    check("part_fitments_verification_check", oneOf(t.verification, FITMENT_VERIFICATIONS)),
    check("part_fitments_status_check", oneOf(t.status, AUTO_PARTS_LINK_STATUSES)),
    check("part_fitments_verified_check", sql`(${t.verification} = 'verified') = (${t.verifiedAt} is not null)`),
    uniqueIndex("part_fitments_pair_key").on(t.productId, t.vehicleModelId),
    index("part_fitments_vehicle_idx").on(t.vehicleModelId).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "part_fitments_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "part_fitments_vehicle_model_id_fkey", columns: [t.vehicleModelId], foreignColumns: [vehicleModels._id] }),
  ],
);

export const fleets = table(
  "fleets",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    name: varchar({ length: 200 }).notNull(),
    contactName: varchar({ length: 200 }),
    contactPhone: varchar({ length: 40 }),
    note: varchar({ length: 500 }),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("fleets_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    uniqueIndex("fleets_customer_id_key").on(t.customerId),
    foreignKey({ name: "fleets_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const customerVehicles = table(
  "customer_vehicles",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    vehicleModelId: idRef(),
    registration: varchar({ length: 40 }),
    /** The registration upper case, letters and digits only ('' when none): one active vehicle per registration. */
    registrationKey: varchar({ length: 40 }).notNull().default(""),
    vin: varchar({ length: 40 }),
    vinKey: varchar({ length: 40 }).notNull().default(""),
    engineNo: varchar({ length: 40 }),
    modelYear: smallint(),
    colour: varchar({ length: 40 }),
    label: varchar({ length: 80 }),
    fleetId: idRef(),
    fleetUnitNo: varchar({ length: 40 }),
    lastOdometerKm: integer(),
    lastOdometerOn: date({ mode: "string" }),
    serviceEveryKm: integer(),
    serviceEveryDays: integer(),
    lastServiceOn: date({ mode: "string" }),
    lastServiceKm: integer(),
    nextServiceOn: date({ mode: "string" }),
    nextServiceKm: integer(),
    remindersOn: boolean().notNull().default(true),
    note: varchar({ length: 500 }),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("customer_vehicles_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    check("customer_vehicles_year_check", sql`${t.modelYear} is null or ${t.modelYear} between 1900 and 2100`),
    check("customer_vehicles_km_check", sql`coalesce(${t.lastOdometerKm}, 0) >= 0 and coalesce(${t.lastServiceKm}, 0) >= 0 and coalesce(${t.nextServiceKm}, 0) >= 0`),
    check("customer_vehicles_interval_check", sql`(${t.serviceEveryKm} is null or ${t.serviceEveryKm} between 1 and 1000000) and (${t.serviceEveryDays} is null or ${t.serviceEveryDays} between 1 and 3650)`),
    check("customer_vehicles_identity_check", sql`${t.registrationKey} <> '' or ${t.vinKey} <> '' or ${t.label} is not null`),
    uniqueIndex("customer_vehicles_registration_key").on(t.registrationKey).where(sql`${t.registrationKey} <> '' and ${t.status} = 'active'`),
    uniqueIndex("customer_vehicles_vin_key").on(t.vinKey).where(sql`${t.vinKey} <> '' and ${t.status} = 'active'`),
    index("customer_vehicles_customer_idx").on(t.customerId),
    index("customer_vehicles_fleet_idx").on(t.fleetId).where(sql`${t.fleetId} is not null`),
    index("customer_vehicles_due_idx").on(t.nextServiceOn).where(sql`${t.status} = 'active' and ${t.remindersOn}`),
    foreignKey({ name: "customer_vehicles_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "customer_vehicles_vehicle_model_id_fkey", columns: [t.vehicleModelId], foreignColumns: [vehicleModels._id] }),
    foreignKey({ name: "customer_vehicles_fleet_id_fkey", columns: [t.fleetId], foreignColumns: [fleets._id] }),
  ],
);

export const vehicleOdometerReadings = table(
  "vehicle_odometer_readings",
  {
    _id: idPk(),
    customerVehicleId: idRef().notNull(),
    readingKm: integer().notNull(),
    readOn: date({ mode: "string" }).notNull(),
    source: text().$type<OdometerSource>().notNull().default("manual"),
    saleId: idRef(),
    note: varchar({ length: 300 }),
    recordedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("vehicle_odometer_readings_source_check", oneOf(t.source, ODOMETER_SOURCES)),
    check("vehicle_odometer_readings_km_check", sql`${t.readingKm} between 0 and 10000000`),
    index("vehicle_odometer_readings_vehicle_idx").on(t.customerVehicleId, t.readOn),
    foreignKey({ name: "vehicle_odometer_readings_vehicle_id_fkey", columns: [t.customerVehicleId], foreignColumns: [customerVehicles._id] }),
  ],
);

export const vehicleLineLinks = table(
  "vehicle_line_links",
  {
    _id: idPk(),
    docKind: text().$type<VehicleLineKind>().notNull(),
    /** The sale's, the return's or the service job's id. */
    documentId: idRef().notNull(),
    documentNumber: varchar({ length: 40 }),
    /** The sale line's or the return line's id; '' for a service job (the job as a whole). */
    lineId: varchar({ length: 24 }).notNull().default(""),
    productId: idRef(),
    itemName: varchar({ length: 400 }),
    qty: qty(),
    /** The line's amount (a return's: the refund), for the cost per vehicle. */
    amount: money(),
    customerId: idRef(),
    customerVehicleId: idRef(),
    vehicleModelId: idRef(),
    odometerKm: integer(),
    returnReason: text().$type<VehicleReturnReason>(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("vehicle_line_links_kind_check", oneOf(t.docKind, VEHICLE_LINE_KINDS)),
    check("vehicle_line_links_reason_check", sql`(${t.returnReason} is null) or (${t.docKind} = 'return' and ${t.returnReason} in (${sql.raw(VEHICLE_RETURN_REASONS.map((value) => `'${value}'`).join(", "))}))`),
    check("vehicle_line_links_vehicle_check", sql`${t.customerVehicleId} is not null or ${t.vehicleModelId} is not null`),
    check("vehicle_line_links_km_check", sql`${t.odometerKm} is null or ${t.odometerKm} >= 0`),
    uniqueIndex("vehicle_line_links_line_key").on(t.docKind, t.documentId, t.lineId),
    index("vehicle_line_links_vehicle_idx").on(t.customerVehicleId).where(sql`${t.customerVehicleId} is not null`),
    index("vehicle_line_links_wrong_fit_idx").on(t.vehicleModelId).where(sql`${t.returnReason} = 'wrong_fit'`),
    foreignKey({ name: "vehicle_line_links_vehicle_id_fkey", columns: [t.customerVehicleId], foreignColumns: [customerVehicles._id] }),
    foreignKey({ name: "vehicle_line_links_vehicle_model_id_fkey", columns: [t.vehicleModelId], foreignColumns: [vehicleModels._id] }),
  ],
);

export const serviceReminders = table(
  "service_reminders",
  {
    _id: idPk(),
    customerVehicleId: idRef().notNull(),
    /** The due point it is for ("2027-01-15|12000"): one reminder per vehicle per due point, never two. */
    dueKey: varchar({ length: 40 }).notNull(),
    dueOn: date({ mode: "string" }),
    dueKm: integer(),
    trigger: text().$type<ReminderTrigger>().notNull(),
    status: text().$type<ReminderStatus>().notNull().default("queued"),
    phone: varchar({ length: 40 }),
    body: varchar({ length: 1000 }),
    skipReason: varchar({ length: 200 }),
    sentAt: at(),
    attempts: integer().notNull().default(0),
    lastAttemptOn: date({ mode: "string" }),
    ...timestamps(),
  },
  (t) => [
    check("service_reminders_trigger_check", oneOf(t.trigger, REMINDER_TRIGGERS)),
    check("service_reminders_status_check", oneOf(t.status, REMINDER_STATUSES)),
    uniqueIndex("service_reminders_due_key").on(t.customerVehicleId, t.dueKey),
    index("service_reminders_queued_idx").on(t.createdAt).where(sql`${t.status} = 'queued'`),
    foreignKey({ name: "service_reminders_vehicle_id_fkey", columns: [t.customerVehicleId], foreignColumns: [customerVehicles._id] }),
  ],
);

export const coreChargeRules = table(
  "core_charge_rules",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** The deposit per unit sold. */
    amount: money().notNull(),
    /** Days the customer has to bring the old part back. */
    returnDays: smallint().notNull().default(30),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("core_charge_rules_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    check("core_charge_rules_amount_check", sql`${t.amount} > 0`),
    check("core_charge_rules_days_check", sql`${t.returnDays} between 1 and 365`),
    uniqueIndex("core_charge_rules_product_id_key").on(t.productId),
    foreignKey({ name: "core_charge_rules_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const coreDeposits = table(
  "core_deposits",
  {
    _id: idPk(),
    saleId: idRef().notNull(),
    saleNumber: varchar({ length: 40 }).notNull(),
    saleLineId: idRef().notNull(),
    productId: idRef().notNull(),
    itemName: varchar({ length: 400 }).notNull(),
    customerId: idRef(),
    customerName: varchar({ length: 200 }),
    customerVehicleId: idRef(),
    locationId: idRef().notNull(),
    qty: qty().notNull(),
    unitAmount: money().notNull(),
    amount: money().notNull(),
    /** The tender the deposit was taken by (cash, card, …); a refund goes back the same way unless told otherwise. */
    method: varchar({ length: 30 }).notNull(),
    dueOn: date({ mode: "string" }).notNull(),
    status: text().$type<CoreDepositStatus>().notNull().default("outstanding"),
    returnedQty: qty().notNull().default(0),
    refundedAmount: money().notNull().default(0),
    forfeitedAmount: money().notNull().default(0),
    settledAt: at(),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("core_deposits_status_check", oneOf(t.status, CORE_DEPOSIT_STATUSES)),
    check("core_deposits_amounts_check", sql`${t.qty} > 0 and ${t.unitAmount} > 0 and ${t.amount} > 0 and ${t.refundedAmount} >= 0 and ${t.forfeitedAmount} >= 0 and ${t.refundedAmount} + ${t.forfeitedAmount} <= ${t.amount}`),
    check("core_deposits_returned_check", sql`${t.returnedQty} >= 0 and ${t.returnedQty} <= ${t.qty}`),
    uniqueIndex("core_deposits_sale_line_id_key").on(t.saleLineId),
    index("core_deposits_outstanding_idx").on(t.dueOn).where(sql`${t.status} = 'outstanding'`),
    index("core_deposits_customer_idx").on(t.customerId),
    foreignKey({ name: "core_deposits_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "core_deposits_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const coreDepositEvents = table(
  "core_deposit_events",
  {
    _id: idPk(),
    depositId: idRef().notNull(),
    kind: text().$type<CoreDepositEventKind>().notNull(),
    qty: qty().notNull(),
    amount: money().notNull(),
    method: varchar({ length: 30 }),
    locationId: idRef().notNull(),
    registerSessionId: idRef(),
    actorId: idRef(),
    note: varchar({ length: 300 }),
    /** Set once its journal exists (the accounting job; the daily sweep posts the rest). */
    postedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("core_deposit_events_kind_check", oneOf(t.kind, CORE_DEPOSIT_EVENT_KINDS)),
    check("core_deposit_events_amount_check", sql`${t.qty} >= 0 and ${t.amount} > 0`),
    uniqueIndex("core_deposit_events_once_key").on(t.depositId, t.kind).where(sql`${t.kind} in ('charge', 'forfeit')`),
    index("core_deposit_events_deposit_idx").on(t.depositId),
    index("core_deposit_events_session_idx").on(t.registerSessionId).where(sql`${t.registerSessionId} is not null`),
    index("core_deposit_events_unposted_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    foreignKey({ name: "core_deposit_events_deposit_id_fkey", columns: [t.depositId], foreignColumns: [coreDeposits._id] }),
  ],
);

export const fleetMaintenancePlans = table(
  "fleet_maintenance_plans",
  {
    _id: idPk(),
    fleetId: idRef().notNull(),
    /** Null: every vehicle of the fleet. */
    customerVehicleId: idRef(),
    task: varchar({ length: 200 }).notNull(),
    everyKm: integer(),
    everyDays: integer(),
    note: varchar({ length: 500 }),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("fleet_maintenance_plans_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    check("fleet_maintenance_plans_every_check", sql`(${t.everyKm} is not null or ${t.everyDays} is not null) and coalesce(${t.everyKm}, 1) between 1 and 1000000 and coalesce(${t.everyDays}, 1) between 1 and 3650`),
    index("fleet_maintenance_plans_fleet_idx").on(t.fleetId),
    foreignKey({ name: "fleet_maintenance_plans_fleet_id_fkey", columns: [t.fleetId], foreignColumns: [fleets._id] }),
    foreignKey({ name: "fleet_maintenance_plans_vehicle_id_fkey", columns: [t.customerVehicleId], foreignColumns: [customerVehicles._id] }),
  ],
);

export const fleetMaintenanceLogs = table(
  "fleet_maintenance_logs",
  {
    _id: idPk(),
    planId: idRef().notNull(),
    customerVehicleId: idRef().notNull(),
    doneOn: date({ mode: "string" }).notNull(),
    odometerKm: integer(),
    cost: money(),
    saleId: idRef(),
    note: varchar({ length: 300 }),
    recordedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("fleet_maintenance_logs_km_check", sql`${t.odometerKm} is null or ${t.odometerKm} >= 0`),
    check("fleet_maintenance_logs_cost_check", sql`${t.cost} is null or ${t.cost} >= 0`),
    index("fleet_maintenance_logs_vehicle_idx").on(t.customerVehicleId, t.doneOn),
    index("fleet_maintenance_logs_plan_idx").on(t.planId, t.doneOn),
    foreignKey({ name: "fleet_maintenance_logs_plan_id_fkey", columns: [t.planId], foreignColumns: [fleetMaintenancePlans._id] }),
    foreignKey({ name: "fleet_maintenance_logs_vehicle_id_fkey", columns: [t.customerVehicleId], foreignColumns: [customerVehicles._id] }),
  ],
);

export const partDiagrams = table(
  "part_diagrams",
  {
    _id: idPk(),
    title: varchar({ length: 200 }).notNull(),
    vehicleModelId: idRef(),
    /** The uploaded image's URL (the shop's files). */
    imageUrl: varchar({ length: 2048 }).notNull(),
    note: varchar({ length: 500 }),
    status: text().$type<AutoPartsRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("part_diagrams_status_check", oneOf(t.status, AUTO_PARTS_ROW_STATUSES)),
    index("part_diagrams_vehicle_idx").on(t.vehicleModelId),
    foreignKey({ name: "part_diagrams_vehicle_model_id_fkey", columns: [t.vehicleModelId], foreignColumns: [vehicleModels._id] }),
  ],
);

export const partDiagramHotspots = table(
  "part_diagram_hotspots",
  {
    _id: idPk(),
    diagramId: idRef().notNull(),
    /** The number printed on the drawing ("12"). */
    callout: varchar({ length: 20 }).notNull(),
    /** Percent of the image's width and height, 0 to 100. */
    x: rate().notNull(),
    y: rate().notNull(),
    productId: idRef().notNull(),
    note: varchar({ length: 200 }),
    position: integer().notNull().default(0),
    status: text().$type<AutoPartsLinkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("part_diagram_hotspots_status_check", oneOf(t.status, AUTO_PARTS_LINK_STATUSES)),
    check("part_diagram_hotspots_xy_check", sql`${t.x} between 0 and 100 and ${t.y} between 0 and 100`),
    index("part_diagram_hotspots_diagram_idx").on(t.diagramId).where(sql`${t.status} = 'active'`),
    index("part_diagram_hotspots_product_idx").on(t.productId).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "part_diagram_hotspots_diagram_id_fkey", columns: [t.diagramId], foreignColumns: [partDiagrams._id] }),
    foreignKey({ name: "part_diagram_hotspots_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const autoPartsSettings = table(
  "auto_parts_settings",
  {
    _id: idPk(),
    /** BT port: one row per shop (posmic keyed it by tenant). */
    key: varchar({ length: 16 }).notNull().default("default"),
    coreReturnDays: smallint().notNull().default(30),
    remindersOn: boolean().notNull().default(true),
    reminderLeadDays: smallint().notNull().default(7),
    reminderLeadKm: integer().notNull().default(300),
    serviceEveryKm: integer().notNull().default(3000),
    serviceEveryDays: integer().notNull().default(90),
    /** When a vehicle has fewer than two readings: the km a day assumed to see a km due coming. */
    kmPerDay: integer().notNull().default(30),
    reminderTemplate: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    check("auto_parts_settings_values_check", sql`${t.coreReturnDays} between 1 and 365 and ${t.reminderLeadDays} between 0 and 60 and ${t.reminderLeadKm} between 0 and 100000 and ${t.serviceEveryKm} between 1 and 1000000 and ${t.serviceEveryDays} between 1 and 3650 and ${t.kmPerDay} between 1 and 2000`),
    uniqueIndex("auto_parts_settings_key").on(t.key),
  ],
);
