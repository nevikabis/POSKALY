import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, cost, idPk, idRef, money, qty, timestamps , table } from "../columns";
import { locations, products } from "./catalog";
import { fixedAssets } from "./accounting";
import { users as staff } from "./identity";
import { customers } from "./parties";
import { jobLines, serviceJobs, type JobSignatureJson } from "./service-jobs";

/**
 * BT L Laundry (D-780; docs/business-types/11-laundry.md). Two type-only features (F1, D-751), a laundry's alone:
 * `laundry.garments` (each garment, its route through the departments, stains and damage, quality control, partial
 * delivery, the minimum order, packages, a customer's addresses and preferences, lost or wrong garment complaints) and
 * `laundry.batches` (wash batches, the chemicals they used from stock and their cost). Built on the job card: a garment
 * belongs to a job line (`job_lines`), so the job's sale at hand over still bills it.
 *
 * - `laundry_settings`: one row per shop (absent: core's defaults): the minimum order, whether QC must pass before hand
 *   over.
 * - `laundry_routes`: a service's route (dry clean, wash and iron, …) as an ordered list of departments. One active route
 *   per name (any case).
 * - `laundry_garments`: one physical garment: its number (`G-…`, numbering), the job, the job line and the owner, its kind,
 *   colour, brand, fabric, the service and the route's departments copied at intake, where it is now (`stage_index`,
 *   `department`), its QC state, how many times it was rewashed, its delivery. Voided, never deleted.
 * - `laundry_garment_stages`: each department a garment entered (in) and left (out), with who and when; a batch's id when
 *   a wash batch moved it.
 * - `laundry_garment_marks`: a stain (its type), damage, a missing button or zip, a colour-bleed warning, with the photo
 *   (a stored file's key) and a pin on it; noted at intake, in process or at hand over. Voided, never deleted.
 * - `laundry_qc_checks`: each inspection (inspector, pass or fail, the reasons); append-only.
 * - `laundry_batches`: a wash batch (`WB-…`): branch, department, machine (free text; Wave 2 links the asset), program,
 *   open → running → done or failed (or cancelled while open); the chemical cost; the stock adjustment that took the
 *   chemicals out (the single stock writer); a failed batch's recovery batch.
 * - `laundry_batch_garments`: the garments in a batch (one row per garment per batch).
 * - `laundry_batch_chemicals`: the chemicals a batch used, at the cost the stock writer took them at; append-only.
 * - `laundry_packages`: household, hotel or corporate plans: a minimum order of their own (0 waives it) and a rate card
 *   (a price per service).
 * - `laundry_customer_profiles`: a customer's package and preferences (starch, fold or hanger, the default service and
 *   address). One per customer.
 * - `laundry_customer_addresses`: a customer's address book. Archived, never deleted.
 * - `laundry_job_profiles`: what a job took from the customer: the package, the address, the preferences copied, the
 *   minimum applied and the job line that tops the job up to it. One per job.
 * - `laundry_complaints`: a lost, wrong or damaged garment (`LC-…`): liability, the compensation and how it was settled
 *   (a cash payout recorded as an expense, or store credit).
 * - `laundry_deliveries`: a hand over of some of a job's garments (partial) or the last of them (final), signed.
 *
 * BT Wave 2 Lane L2 (D-783). Garment tags are Lane S's `tags` (subject `garment`): no table here. The rest:
 * - `laundry_machines`: the machine register on accounting's fixed assets: one machine per asset, its type (wash, dry,
 *   dry clean, press, iron), capacity in kg and branch. Down or not is Lane S's downtime (`assetAvailable`).
 * - `laundry_riders`: the staff members who pick up and drop off, with a phone and a vehicle.
 * - `laundry_errands`: a pickup or a drop-off (`LD-…`): the job, the customer's address (copied), the time window, the
 *   rider, the charge (a labour line on the job, kept in step), the proof at the door (OTP or signature), the delivery it
 *   made; requested → assigned → out → done, failed (tried again) or cancelled.
 * - `laundry_errand_attempts`: each try at the door, done or failed with the reason; append-only.
 */

export const LAUNDRY_DEPARTMENTS = ["sorting", "spotting", "wash", "dry_clean", "dry", "iron", "press", "fold", "repair", "qc", "packing"] as const;
export type LaundryDepartment = (typeof LAUNDRY_DEPARTMENTS)[number];
/** The departments a wash batch runs in. */
export const LAUNDRY_BATCH_DEPARTMENTS = ["wash", "dry_clean", "dry"] as const;
export type LaundryBatchDepartment = (typeof LAUNDRY_BATCH_DEPARTMENTS)[number];
export const LAUNDRY_GARMENT_STATUSES = ["received", "in_process", "ready", "delivered", "lost", "void"] as const;
export type LaundryGarmentStatus = (typeof LAUNDRY_GARMENT_STATUSES)[number];
export const LAUNDRY_QC_STATES = ["pending", "passed", "failed"] as const;
export type LaundryQcState = (typeof LAUNDRY_QC_STATES)[number];
export const LAUNDRY_MARK_KINDS = ["stain", "damage", "tear", "missing_button", "missing_zip", "colour_bleed", "shrink_risk", "other"] as const;
export type LaundryMarkKind = (typeof LAUNDRY_MARK_KINDS)[number];
export const LAUNDRY_STAIN_TYPES = ["oil", "ink", "wine", "blood", "food", "rust", "sweat", "paint", "makeup", "mud", "unknown"] as const;
export type LaundryStainType = (typeof LAUNDRY_STAIN_TYPES)[number];
export const LAUNDRY_MARK_STAGES = ["intake", "process", "handover"] as const;
export type LaundryMarkStage = (typeof LAUNDRY_MARK_STAGES)[number];
export const LAUNDRY_QC_RESULTS = ["pass", "fail"] as const;
export type LaundryQcResult = (typeof LAUNDRY_QC_RESULTS)[number];
export const LAUNDRY_BATCH_STATUSES = ["open", "running", "done", "failed", "cancelled"] as const;
export type LaundryBatchStatus = (typeof LAUNDRY_BATCH_STATUSES)[number];
export const LAUNDRY_PACKAGE_KINDS = ["household", "hotel", "corporate"] as const;
export type LaundryPackageKind = (typeof LAUNDRY_PACKAGE_KINDS)[number];
export const LAUNDRY_STARCH_LEVELS = ["none", "light", "medium", "heavy"] as const;
export type LaundryStarch = (typeof LAUNDRY_STARCH_LEVELS)[number];
export const LAUNDRY_FINISHES = ["fold", "hanger"] as const;
export type LaundryFinish = (typeof LAUNDRY_FINISHES)[number];
export const LAUNDRY_COMPLAINT_KINDS = ["lost", "wrong_garment", "damaged", "other"] as const;
export type LaundryComplaintKind = (typeof LAUNDRY_COMPLAINT_KINDS)[number];
export const LAUNDRY_COMPLAINT_STATUSES = ["open", "settled", "rejected"] as const;
export type LaundryComplaintStatus = (typeof LAUNDRY_COMPLAINT_STATUSES)[number];
export const LAUNDRY_LIABILITIES = ["shop", "customer", "shared", "none"] as const;
export type LaundryLiability = (typeof LAUNDRY_LIABILITIES)[number];
export const LAUNDRY_SETTLEMENTS = ["payout", "store_credit", "none"] as const;
export type LaundrySettlement = (typeof LAUNDRY_SETTLEMENTS)[number];
export const LAUNDRY_DELIVERY_KINDS = ["partial", "final"] as const;
export type LaundryDeliveryKind = (typeof LAUNDRY_DELIVERY_KINDS)[number];
export const LAUNDRY_ROW_STATUSES = ["active", "archived"] as const;
export type LaundryRowStatus = (typeof LAUNDRY_ROW_STATUSES)[number];
/** BT L2 (D-783): what a machine in the register does. */
export const LAUNDRY_MACHINE_TYPES = ["wash", "dry", "dry_clean", "press", "iron"] as const;
export type LaundryMachineType = (typeof LAUNDRY_MACHINE_TYPES)[number];
export const LAUNDRY_ERRAND_KINDS = ["pickup", "delivery"] as const;
export type LaundryErrandKind = (typeof LAUNDRY_ERRAND_KINDS)[number];
export const LAUNDRY_ERRAND_STATUSES = ["requested", "assigned", "out", "done", "failed", "cancelled"] as const;
export type LaundryErrandStatus = (typeof LAUNDRY_ERRAND_STATUSES)[number];
export const LAUNDRY_ERRAND_PROOFS = ["otp", "signature"] as const;
export type LaundryErrandProof = (typeof LAUNDRY_ERRAND_PROOFS)[number];
export const LAUNDRY_FAIL_REASONS = ["not_home", "wrong_address", "refused", "unreachable", "not_ready", "weather", "other"] as const;
export type LaundryFailReason = (typeof LAUNDRY_FAIL_REASONS)[number];
export const LAUNDRY_ATTEMPT_OUTCOMES = ["done", "failed"] as const;
export type LaundryAttemptOutcome = (typeof LAUNDRY_ATTEMPT_OUTCOMES)[number];
/** BT L3 (D-787): when the door code goes to the customer by SMS or WhatsApp: at booking, or when the rider leaves. */
export const LAUNDRY_CODE_SEND_TIMES = ["booking", "out"] as const;
export type LaundryCodeSendTime = (typeof LAUNDRY_CODE_SEND_TIMES)[number];
/** BT L3 (D-787): a rider's cash: collected at a door (cash on delivery), handed in at a register. */
export const LAUNDRY_RIDER_CASH_KINDS = ["collected", "handed_in"] as const;
export type LaundryRiderCashKind = (typeof LAUNDRY_RIDER_CASH_KINDS)[number];

/** A package's price for one service ("Dry clean": 250). */
export interface LaundryRateJson {
  service: string;
  price: number;
}

/** The preferences copied onto a job at intake. */
export interface LaundryPreferencesJson {
  starch: LaundryStarch | null;
  finish: LaundryFinish | null;
  note: string | null;
}

/** A pin on a mark's photo, in percent of the image (0–100). */
export interface LaundryPinJson {
  x: number;
  y: number;
}

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));
const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${list(values)})`;
const nullOrOneOf = (column: unknown, values: readonly string[]) => sql`${column} is null or ${column} in (${list(values)})`;

export const laundrySettings = table(
  "laundry_settings",
  {
    _id: idPk(),
    /** The shop's minimum order per job; 0: none. */
    minimumOrder: money().notNull().default(0),
    /** The minimum top-up line's text on the job and the sale. */
    minimumLabel: varchar({ length: 120 }).notNull().default("Minimum order"),
    /** A garment must pass QC before it is ready and handed over. */
    qcRequired: boolean().notNull().default(true),
    /** BT L2 (D-783): a pickup's charge and a drop-off's, put on the job (0: free). */
    pickupCharge: money().notNull().default(0),
    deliveryCharge: money().notNull().default(0),
    /** No pickup or delivery charge once the job's garments come to this much; null: always charged. */
    freeDeliveryOver: money(),
    /** The charge line's text on the job and the sale. */
    deliveryLabel: varchar({ length: 120 }).notNull().default("Pickup and delivery"),
    /** BT L3 (D-787): when the door code is sent to the customer (SMS or WhatsApp). */
    codeSendAt: text().$type<LaundryCodeSendTime>().notNull().default("booking"),
    /** BT L3 (D-787): a rider holding more cash than this is warned (null: no amount limit). */
    riderCashLimit: money(),
    /** BT L3 (D-787): a rider holding cash longer than this many hours is warned (null: no age limit). */
    riderCashHours: integer(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_settings_singleton_key").on(sql`(true)`),
    check("laundry_settings_minimum_check", sql`${t.minimumOrder} >= 0`),
    check("laundry_settings_delivery_check", sql`${t.pickupCharge} >= 0 and ${t.deliveryCharge} >= 0 and (${t.freeDeliveryOver} is null or ${t.freeDeliveryOver} >= 0)`),
    check("laundry_settings_code_send_at_check", oneOf(t.codeSendAt, LAUNDRY_CODE_SEND_TIMES)),
    check("laundry_settings_rider_cash_check", sql`(${t.riderCashLimit} is null or ${t.riderCashLimit} >= 0) and (${t.riderCashHours} is null or ${t.riderCashHours} between 1 and 720)`),
  ],
);

export const laundryRoutes = table(
  "laundry_routes",
  {
    _id: idPk(),
    /** The service it is the route of ("Dry clean"); the garment's service names it. */
    name: varchar({ length: 80 }).notNull(),
    /** The departments in order: ["sorting", "dry_clean", "press", "qc", "packing"]. */
    stages: jsonb().$type<LaundryDepartment[]>().notNull(),
    status: text().$type<LaundryRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("laundry_routes_status_check", oneOf(t.status, LAUNDRY_ROW_STATUSES)),
    check("laundry_routes_stages_check", sql`jsonb_typeof(${t.stages}) = 'array' and jsonb_array_length(${t.stages}) between 1 and 12`),
    uniqueIndex("laundry_routes_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
  ],
);

export const laundryGarments = table(
  "laundry_garments",
  {
    _id: idPk(),
    /** G-000001: from the business's numbering, inside the intake's transaction (Wave 2 prints it on the tag). */
    number: varchar({ length: 40 }).notNull(),
    jobId: idRef().notNull(),
    /** The job line that bills it; null only once voided (a line made for it alone goes with it). */
    jobLineId: idRef(),
    /** Intake made its line (one garment, its price): voiding the garment takes the line off too. */
    ownLine: boolean().notNull().default(false),
    /** The owner (the job's customer at intake). */
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    /** What it is: "Shirt", "Saree", "Suit jacket". */
    kind: varchar({ length: 80 }).notNull(),
    colour: varchar({ length: 60 }),
    brand: varchar({ length: 80 }),
    fabric: varchar({ length: 60 }),
    /** The service ("Dry clean"): the route's name. */
    service: varchar({ length: 80 }).notNull(),
    routeId: idRef(),
    /** The route's departments, copied at intake: a later change of the route does not move a garment in process. */
    stages: jsonb().$type<LaundryDepartment[]>().notNull(),
    /** Where it is in `stages`: -1 not started; `stages.length` finished. */
    stageIndex: smallint().notNull().default(-1),
    /** The department it is in now (null: not in one). */
    department: text().$type<LaundryDepartment>(),
    status: text().$type<LaundryGarmentStatus>().notNull().default("received"),
    qcState: text().$type<LaundryQcState>().notNull().default("pending"),
    rewashCount: smallint().notNull().default(0),
    /** A colour-bleed mark: a batch warns when it mixes this garment with others. */
    bleedRisk: boolean().notNull().default(false),
    /** BT L2 (D-783): its weight in kg when weighed at intake: a batch's load adds them up. */
    weightKg: qty(),
    note: varchar({ length: 500 }),
    deliveryId: idRef(),
    deliveredAt: at(),
    voidReason: varchar({ length: 300 }),
    createdBy: idRef(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_garments_number_key").on(t.number),
    uniqueIndex("laundry_garments_request_key").on(t.jobId, t.requestKey).where(sql`${t.requestKey} is not null`),
    index("laundry_garments_job_idx").on(t.jobId),
    index("laundry_garments_line_idx").on(t.jobLineId),
    index("laundry_garments_customer_idx").on(t.customerId),
    index("laundry_garments_queue_idx").on(t.locationId, t.department, t.updatedAt).where(sql`${t.status} = 'in_process'`),
    check("laundry_garments_status_check", oneOf(t.status, LAUNDRY_GARMENT_STATUSES)),
    check("laundry_garments_qc_check", oneOf(t.qcState, LAUNDRY_QC_STATES)),
    check("laundry_garments_department_check", nullOrOneOf(t.department, LAUNDRY_DEPARTMENTS)),
    check("laundry_garments_stage_check", sql`${t.stageIndex} >= -1 and ${t.rewashCount} >= 0`),
    check("laundry_garments_delivered_check", sql`(${t.status} = 'delivered') = (${t.deliveredAt} is not null)`),
    check("laundry_garments_line_check", sql`${t.status} = 'void' or ${t.jobLineId} is not null`),
    check("laundry_garments_weight_check", sql`${t.weightKg} is null or ${t.weightKg} > 0`),
    foreignKey({ name: "laundry_garments_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "laundry_garments_job_line_id_fkey", columns: [t.jobLineId], foreignColumns: [jobLines._id] }),
    foreignKey({ name: "laundry_garments_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "laundry_garments_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "laundry_garments_route_id_fkey", columns: [t.routeId], foreignColumns: [laundryRoutes._id] }),
  ],
);

export const laundryGarmentStages = table(
  "laundry_garment_stages",
  {
    _id: idPk(),
    garmentId: idRef().notNull(),
    department: text().$type<LaundryDepartment>().notNull(),
    /** The garment's pass through its route (0 the first, 1 after one rewash, …). */
    pass: smallint().notNull().default(0),
    inAt: at().notNull(),
    inBy: idRef(),
    outAt: at(),
    outBy: idRef(),
    /** The wash batch that moved it in or out, when one did. */
    batchId: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("laundry_garment_stages_garment_idx").on(t.garmentId, t.inAt),
    index("laundry_garment_stages_department_idx").on(t.department, t.inAt),
    // A garment is in one department at a time.
    uniqueIndex("laundry_garment_stages_open_key").on(t.garmentId).where(sql`${t.outAt} is null`),
    check("laundry_garment_stages_department_check", oneOf(t.department, LAUNDRY_DEPARTMENTS)),
    check("laundry_garment_stages_order_check", sql`${t.outAt} is null or ${t.outAt} >= ${t.inAt}`),
    foreignKey({ name: "laundry_garment_stages_garment_id_fkey", columns: [t.garmentId], foreignColumns: [laundryGarments._id] }),
  ],
);

export const laundryGarmentMarks = table(
  "laundry_garment_marks",
  {
    _id: idPk(),
    garmentId: idRef().notNull(),
    kind: text().$type<LaundryMarkKind>().notNull(),
    /** For a stain. */
    stainType: text().$type<LaundryStainType>(),
    /** Where on the garment: "left cuff", "back". */
    place: varchar({ length: 120 }),
    note: varchar({ length: 500 }),
    /** A stored file's key (the files module's upload); the page signs the link. */
    photoKey: text(),
    photoName: varchar({ length: 200 }),
    pin: jsonb().$type<LaundryPinJson>(),
    stage: text().$type<LaundryMarkStage>().notNull().default("intake"),
    status: text().$type<"active" | "void">().notNull().default("active"),
    addedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("laundry_garment_marks_garment_idx").on(t.garmentId),
    check("laundry_garment_marks_kind_check", oneOf(t.kind, LAUNDRY_MARK_KINDS)),
    check("laundry_garment_marks_stain_check", sql`(${t.stainType} is null) or (${t.kind} = 'stain' and ${t.stainType} in (${list(LAUNDRY_STAIN_TYPES)}))`),
    check("laundry_garment_marks_stage_check", oneOf(t.stage, LAUNDRY_MARK_STAGES)),
    check("laundry_garment_marks_status_check", sql`${t.status} in ('active', 'void')`),
    foreignKey({ name: "laundry_garment_marks_garment_id_fkey", columns: [t.garmentId], foreignColumns: [laundryGarments._id] }),
  ],
);

export const laundryQcChecks = table(
  "laundry_qc_checks",
  {
    _id: idPk(),
    garmentId: idRef().notNull(),
    inspectorId: idRef().notNull(),
    inspectorName: varchar({ length: 160 }),
    result: text().$type<LaundryQcResult>().notNull(),
    /** Why it failed: ["stain remains", "creased"]. */
    reasons: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    note: varchar({ length: 500 }),
    at: at().notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    index("laundry_qc_checks_garment_idx").on(t.garmentId, t.at),
    check("laundry_qc_checks_result_check", oneOf(t.result, LAUNDRY_QC_RESULTS)),
    foreignKey({ name: "laundry_qc_checks_garment_id_fkey", columns: [t.garmentId], foreignColumns: [laundryGarments._id] }),
  ],
);

/** BT L2 (D-783): a machine of the register: a fixed asset of accounting with what it does and how much it takes. */
export const laundryMachines = table(
  "laundry_machines",
  {
    _id: idPk(),
    /** The fixed asset it is (accounting's register: number, cost, depreciation; Lane S's tickets and downtime). */
    assetId: idRef().notNull(),
    /** Its branch (the asset's, else chosen). */
    locationId: idRef().notNull(),
    /** "Washer 2": the asset's name unless given. */
    name: varchar({ length: 120 }).notNull(),
    machineType: text().$type<LaundryMachineType>().notNull(),
    /** The most one load may weigh; null: not limited. */
    capacityKg: qty(),
    note: varchar({ length: 500 }),
    status: text().$type<LaundryRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_machines_asset_key").on(t.assetId).where(sql`${t.status} = 'active'`),
    index("laundry_machines_location_idx").on(t.locationId, t.machineType),
    check("laundry_machines_type_check", oneOf(t.machineType, LAUNDRY_MACHINE_TYPES)),
    check("laundry_machines_status_check", oneOf(t.status, LAUNDRY_ROW_STATUSES)),
    check("laundry_machines_capacity_check", sql`${t.capacityKg} is null or ${t.capacityKg} > 0`),
    foreignKey({ name: "laundry_machines_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
    foreignKey({ name: "laundry_machines_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const laundryBatches = table(
  "laundry_batches",
  {
    _id: idPk(),
    /** WB-000001: from the business's numbering, inside the batch's transaction. */
    number: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    department: text().$type<LaundryBatchDepartment>().notNull(),
    /** The machine's name as it was (kept for history; Wave 1's batches have only this). */
    machine: varchar({ length: 120 }),
    /** BT L2 (D-783): the machine of the register it ran in. */
    machineId: idRef(),
    /** What the load weighed in kg (given, else its garments' weights); null: not weighed. */
    loadKg: qty(),
    program: varchar({ length: 120 }),
    status: text().$type<LaundryBatchStatus>().notNull().default("open"),
    startedAt: at(),
    endedAt: at(),
    /** What its chemicals cost (the stock writer's cost when they left). */
    chemicalCost: cost().notNull().default(0),
    /** The applied stock adjustment that took the chemicals out (`internal_use`). */
    adjustmentId: idRef(),
    failReason: varchar({ length: 500 }),
    /** A failed batch's garments run again in this batch. */
    recoveryBatchId: idRef(),
    /** This batch re-runs that failed one. */
    recoveryOfId: idRef(),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_batches_number_key").on(t.number),
    uniqueIndex("laundry_batches_request_key").on(t.createdBy, t.requestKey).where(sql`${t.requestKey} is not null`),
    uniqueIndex("laundry_batches_recovery_of_key").on(t.recoveryOfId).where(sql`${t.recoveryOfId} is not null`),
    index("laundry_batches_location_idx").on(t.locationId, t.status, t.createdAt),
    check("laundry_batches_status_check", oneOf(t.status, LAUNDRY_BATCH_STATUSES)),
    check("laundry_batches_department_check", oneOf(t.department, LAUNDRY_BATCH_DEPARTMENTS)),
    check("laundry_batches_cost_check", sql`${t.chemicalCost} >= 0`),
    check("laundry_batches_started_check", sql`(${t.status} in ('open', 'cancelled')) or (${t.startedAt} is not null)`),
    check("laundry_batches_load_check", sql`${t.loadKg} is null or ${t.loadKg} > 0`),
    index("laundry_batches_machine_idx").on(t.machineId, t.status),
    foreignKey({ name: "laundry_batches_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "laundry_batches_machine_id_fkey", columns: [t.machineId], foreignColumns: [laundryMachines._id] }),
  ],
);

export const laundryBatchGarments = table(
  "laundry_batch_garments",
  {
    _id: idPk(),
    batchId: idRef().notNull(),
    garmentId: idRef().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_batch_garments_key").on(t.batchId, t.garmentId),
    index("laundry_batch_garments_garment_idx").on(t.garmentId),
    foreignKey({ name: "laundry_batch_garments_batch_id_fkey", columns: [t.batchId], foreignColumns: [laundryBatches._id] }),
    foreignKey({ name: "laundry_batch_garments_garment_id_fkey", columns: [t.garmentId], foreignColumns: [laundryGarments._id] }),
  ],
);

export const laundryBatchChemicals = table(
  "laundry_batch_chemicals",
  {
    _id: idPk(),
    batchId: idRef().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    name: varchar({ length: 200 }).notNull(),
    qty: qty().notNull(),
    /** Null: the stock writer knew no cost for it. */
    unitCost: cost(),
    lineCost: cost().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("laundry_batch_chemicals_batch_idx").on(t.batchId),
    check("laundry_batch_chemicals_qty_check", sql`${t.qty} > 0 and ${t.lineCost} >= 0`),
    foreignKey({ name: "laundry_batch_chemicals_batch_id_fkey", columns: [t.batchId], foreignColumns: [laundryBatches._id] }),
    foreignKey({ name: "laundry_batch_chemicals_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const laundryPackages = table(
  "laundry_packages",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    kind: text().$type<LaundryPackageKind>().notNull(),
    /** Its own minimum order per job; null: the shop's; 0: none. */
    minimumOrder: money(),
    /** The price per service for its customers. */
    rates: jsonb().$type<LaundryRateJson[]>().notNull().default(sql`'[]'::jsonb`),
    note: varchar({ length: 500 }),
    status: text().$type<LaundryRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("laundry_packages_kind_check", oneOf(t.kind, LAUNDRY_PACKAGE_KINDS)),
    check("laundry_packages_status_check", oneOf(t.status, LAUNDRY_ROW_STATUSES)),
    check("laundry_packages_minimum_check", sql`${t.minimumOrder} is null or ${t.minimumOrder} >= 0`),
    uniqueIndex("laundry_packages_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
  ],
);

export const laundryCustomerAddresses = table(
  "laundry_customer_addresses",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    /** "Home", "Office", "Hotel back gate". */
    label: varchar({ length: 60 }).notNull(),
    address: varchar({ length: 500 }).notNull(),
    area: varchar({ length: 120 }),
    landmark: varchar({ length: 200 }),
    phone: varchar({ length: 40 }),
    status: text().$type<LaundryRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    index("laundry_customer_addresses_customer_idx").on(t.customerId),
    check("laundry_customer_addresses_status_check", oneOf(t.status, LAUNDRY_ROW_STATUSES)),
    foreignKey({ name: "laundry_customer_addresses_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const laundryCustomerProfiles = table(
  "laundry_customer_profiles",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    packageId: idRef(),
    starch: text().$type<LaundryStarch>(),
    finish: text().$type<LaundryFinish>(),
    defaultService: varchar({ length: 80 }),
    defaultAddressId: idRef(),
    note: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_customer_profiles_customer_key").on(t.customerId),
    check("laundry_customer_profiles_starch_check", nullOrOneOf(t.starch, LAUNDRY_STARCH_LEVELS)),
    check("laundry_customer_profiles_finish_check", nullOrOneOf(t.finish, LAUNDRY_FINISHES)),
    foreignKey({ name: "laundry_customer_profiles_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "laundry_customer_profiles_package_id_fkey", columns: [t.packageId], foreignColumns: [laundryPackages._id] }),
    foreignKey({ name: "laundry_customer_profiles_address_id_fkey", columns: [t.defaultAddressId], foreignColumns: [laundryCustomerAddresses._id] }),
  ],
);

export const laundryJobProfiles = table(
  "laundry_job_profiles",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    packageId: idRef(),
    addressId: idRef(),
    preferences: jsonb().$type<LaundryPreferencesJson>(),
    /** The minimum order this job is held to (the package's, else the shop's when it was set). */
    minimumOrder: money().notNull().default(0),
    /** The labour line that tops the job up to its minimum (absent while the garments reach it). */
    minimumLineId: idRef(),
    /** BT L2 (D-783): the labour line that charges the job's pickups and drop-offs (absent while nothing is charged). */
    deliveryLineId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_job_profiles_job_key").on(t.jobId),
    check("laundry_job_profiles_minimum_check", sql`${t.minimumOrder} >= 0`),
    foreignKey({ name: "laundry_job_profiles_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "laundry_job_profiles_package_id_fkey", columns: [t.packageId], foreignColumns: [laundryPackages._id] }),
    foreignKey({ name: "laundry_job_profiles_address_id_fkey", columns: [t.addressId], foreignColumns: [laundryCustomerAddresses._id] }),
  ],
);

export const laundryComplaints = table(
  "laundry_complaints",
  {
    _id: idPk(),
    /** LC-000001: from the business's numbering, inside the complaint's transaction. */
    number: varchar({ length: 40 }).notNull(),
    garmentId: idRef().notNull(),
    jobId: idRef().notNull(),
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    kind: text().$type<LaundryComplaintKind>().notNull(),
    description: varchar({ length: 1000 }).notNull(),
    /** For a wrong garment: the one the customer was given instead. */
    otherGarmentId: idRef(),
    /** What the customer says the garment was worth. */
    declaredValue: money(),
    status: text().$type<LaundryComplaintStatus>().notNull().default("open"),
    liability: text().$type<LaundryLiability>(),
    compensation: money().notNull().default(0),
    settlement: text().$type<LaundrySettlement>(),
    /** A payout: the expense that recorded it (Dr the category / Cr the money account, posted after commit). */
    expenseId: idRef(),
    /** Store credit: the lot given (goodwill: Dr goodwill_expense / Cr store_credit_payable). */
    storeCreditId: idRef(),
    decisionNote: varchar({ length: 500 }),
    decidedAt: at(),
    decidedBy: idRef(),
    createdBy: idRef(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_complaints_number_key").on(t.number),
    uniqueIndex("laundry_complaints_request_key").on(t.createdBy, t.requestKey).where(sql`${t.requestKey} is not null`),
    index("laundry_complaints_garment_idx").on(t.garmentId),
    index("laundry_complaints_status_idx").on(t.locationId, t.status, t.createdAt),
    check("laundry_complaints_kind_check", oneOf(t.kind, LAUNDRY_COMPLAINT_KINDS)),
    check("laundry_complaints_status_check", oneOf(t.status, LAUNDRY_COMPLAINT_STATUSES)),
    check("laundry_complaints_liability_check", nullOrOneOf(t.liability, LAUNDRY_LIABILITIES)),
    check("laundry_complaints_settlement_check", nullOrOneOf(t.settlement, LAUNDRY_SETTLEMENTS)),
    check("laundry_complaints_amounts_check", sql`${t.compensation} >= 0 and (${t.declaredValue} is null or ${t.declaredValue} >= 0)`),
    check("laundry_complaints_settled_check", sql`(${t.status} = 'open') = (${t.decidedAt} is null)`),
    foreignKey({ name: "laundry_complaints_garment_id_fkey", columns: [t.garmentId], foreignColumns: [laundryGarments._id] }),
    foreignKey({ name: "laundry_complaints_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "laundry_complaints_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const laundryDeliveries = table(
  "laundry_deliveries",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    kind: text().$type<LaundryDeliveryKind>().notNull(),
    garmentCount: integer().notNull(),
    receiverName: varchar({ length: 160 }),
    signature: jsonb().$type<JobSignatureJson>(),
    note: varchar({ length: 500 }),
    deliveredAt: at().notNull(),
    deliveredBy: idRef(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    index("laundry_deliveries_job_idx").on(t.jobId, t.deliveredAt),
    uniqueIndex("laundry_deliveries_request_key").on(t.jobId, t.requestKey).where(sql`${t.requestKey} is not null`),
    check("laundry_deliveries_kind_check", oneOf(t.kind, LAUNDRY_DELIVERY_KINDS)),
    check("laundry_deliveries_count_check", sql`${t.garmentCount} > 0`),
    foreignKey({ name: "laundry_deliveries_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
  ],
);

/** BT L2 (D-783): a staff member who picks up and drops off. */
export const laundryRiders = table(
  "laundry_riders",
  {
    _id: idPk(),
    staffId: varchar({ length: 24 }).notNull(),
    /** The branch they ride for (null: every branch). */
    locationId: idRef(),
    phone: varchar({ length: 40 }),
    /** "Motorbike · DHA-12-3456". */
    vehicle: varchar({ length: 120 }),
    status: text().$type<LaundryRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_riders_staff_key").on(t.staffId).where(sql`${t.status} = 'active'`),
    check("laundry_riders_status_check", oneOf(t.status, LAUNDRY_ROW_STATUSES)),
    foreignKey({ name: "laundry_riders_staff_id_fkey", columns: [t.staffId], foreignColumns: [staff.id] }),
    foreignKey({ name: "laundry_riders_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

/** BT L2 (D-783): a pickup or a drop-off at a customer's address. */
export const laundryErrands = table(
  "laundry_errands",
  {
    _id: idPk(),
    /** LD-000001: from the business's numbering, inside the request's transaction. */
    number: varchar({ length: 40 }).notNull(),
    kind: text().$type<LaundryErrandKind>().notNull(),
    /** The job it serves (a pickup opens one when none is named). */
    jobId: idRef().notNull(),
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    /** The customer's address-book entry, and its words copied (an address changed later does not move a run). */
    addressId: idRef(),
    address: varchar({ length: 700 }).notNull(),
    phone: varchar({ length: 40 }),
    windowStart: at().notNull(),
    windowEnd: at().notNull(),
    riderId: idRef(),
    status: text().$type<LaundryErrandStatus>().notNull().default("requested"),
    /** What this run adds to the job's charge line (0: free). */
    charge: money().notNull().default(0),
    /** A drop-off: the garments it takes (empty: every garment still in the shop, and the job is handed over). */
    garmentIds: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** A drop-off: the code the customer reads out (sha-256 of the errand's id and the code; never the code). */
    otpHash: varchar({ length: 64 }),
    otpSetAt: at(),
    /** BT L3 (D-787): the channels the code went out on ("sms,whatsapp"; null: none, the code was shown to staff once). */
    otpSentVia: varchar({ length: 60 }),
    otpSentAt: at(),
    /** BT L3 (D-787): the one resend on request. */
    otpResentAt: at(),
    /** BT L3 (D-787): a drop-off whose rider collects the job's balance in cash at the door. */
    cashOnDelivery: boolean().notNull().default(false),
    /** BT L3 (D-787): what the rider collected (the customer receipt on the hand over's sale). */
    cashCollected: money(),
    proof: text().$type<LaundryErrandProof>(),
    signature: jsonb().$type<JobSignatureJson>(),
    receiverName: varchar({ length: 160 }),
    /** A pickup: how many garments the rider took. */
    garmentCount: integer(),
    attempts: smallint().notNull().default(0),
    failReason: text().$type<LaundryFailReason>(),
    /** The garments' delivery it made (a drop-off). */
    deliveryId: idRef(),
    doneAt: at(),
    note: varchar({ length: 500 }),
    cancelReason: varchar({ length: 300 }),
    createdBy: idRef(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_errands_number_key").on(t.number),
    uniqueIndex("laundry_errands_request_key").on(t.createdBy, t.requestKey).where(sql`${t.requestKey} is not null`),
    index("laundry_errands_job_idx").on(t.jobId),
    index("laundry_errands_rider_idx").on(t.riderId, t.windowStart),
    index("laundry_errands_location_idx").on(t.locationId, t.status, t.windowStart),
    check("laundry_errands_kind_check", oneOf(t.kind, LAUNDRY_ERRAND_KINDS)),
    check("laundry_errands_status_check", oneOf(t.status, LAUNDRY_ERRAND_STATUSES)),
    check("laundry_errands_proof_check", nullOrOneOf(t.proof, LAUNDRY_ERRAND_PROOFS)),
    check("laundry_errands_fail_reason_check", nullOrOneOf(t.failReason, LAUNDRY_FAIL_REASONS)),
    check("laundry_errands_window_check", sql`${t.windowEnd} > ${t.windowStart}`),
    check("laundry_errands_charge_check", sql`${t.charge} >= 0 and ${t.attempts} >= 0`),
    check("laundry_errands_done_check", sql`(${t.status} = 'done') = (${t.doneAt} is not null)`),
    foreignKey({ name: "laundry_errands_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "laundry_errands_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "laundry_errands_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "laundry_errands_address_id_fkey", columns: [t.addressId], foreignColumns: [laundryCustomerAddresses._id] }),
    foreignKey({ name: "laundry_errands_rider_id_fkey", columns: [t.riderId], foreignColumns: [laundryRiders._id] }),
  ],
);

/** BT L2 (D-783): each try at the door; append-only. */
export const laundryErrandAttempts = table(
  "laundry_errand_attempts",
  {
    _id: idPk(),
    errandId: idRef().notNull(),
    riderId: idRef(),
    outcome: text().$type<LaundryAttemptOutcome>().notNull(),
    reason: text().$type<LaundryFailReason>(),
    note: varchar({ length: 500 }),
    at: at().notNull().defaultNow(),
    by: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("laundry_errand_attempts_errand_idx").on(t.errandId, t.at),
    check("laundry_errand_attempts_outcome_check", oneOf(t.outcome, LAUNDRY_ATTEMPT_OUTCOMES)),
    check("laundry_errand_attempts_reason_check", sql`(${t.outcome} = 'done' and ${t.reason} is null) or (${t.outcome} = 'failed' and ${t.reason} in (${list(LAUNDRY_FAIL_REASONS)}))`),
    foreignKey({ name: "laundry_errand_attempts_errand_id_fkey", columns: [t.errandId], foreignColumns: [laundryErrands._id] }),
  ],
);

/**
 * BT L3 (D-787): a rider's cash, append-only. `collected`: a cash-on-delivery drop-off's balance taken at the door (its customer
 * receipt; one per errand); `handed_in`: cash handed in at a register (a drawer `in` event in that session, posted after the
 * commit as the till's cash movements are). A collected row posts Dr cash in transit / Cr the branch's cash after the commit
 * (`laundry_rider_cash`), so the drawer's `in` (Dr cash / Cr cash in transit) nets it.
 */
export const laundryRiderCash = table(
  "laundry_rider_cash",
  {
    _id: idPk(),
    riderId: idRef().notNull(),
    locationId: idRef().notNull(),
    kind: text().$type<LaundryRiderCashKind>().notNull(),
    amount: money().notNull(),
    errandId: idRef(),
    saleId: idRef(),
    receiptId: idRef(),
    registerSessionId: idRef(),
    /** The drawer event's request id (`laundry-rider-cash_<id>`). */
    cashRequestId: varchar({ length: 80 }),
    note: varchar({ length: 300 }),
    by: idRef(),
    at: at().notNull().defaultNow(),
    requestKey: varchar({ length: 200 }),
    /** When its journal was written (a collected row; the reconcile scans the rows without). */
    postedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_rider_cash_errand_key").on(t.errandId).where(sql`${t.kind} = 'collected'`),
    uniqueIndex("laundry_rider_cash_request_key").on(t.by, t.requestKey).where(sql`${t.requestKey} is not null`),
    index("laundry_rider_cash_rider_idx").on(t.riderId, t.at),
    check("laundry_rider_cash_kind_check", oneOf(t.kind, LAUNDRY_RIDER_CASH_KINDS)),
    check("laundry_rider_cash_amount_check", sql`${t.amount} > 0`),
    check("laundry_rider_cash_shape_check", sql`(${t.kind} = 'collected' and ${t.errandId} is not null) or (${t.kind} = 'handed_in' and ${t.registerSessionId} is not null and ${t.cashRequestId} is not null)`),
    foreignKey({ name: "laundry_rider_cash_rider_id_fkey", columns: [t.riderId], foreignColumns: [laundryRiders._id] }),
    foreignKey({ name: "laundry_rider_cash_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "laundry_rider_cash_errand_id_fkey", columns: [t.errandId], foreignColumns: [laundryErrands._id] }),
  ],
);

/** BT L3 (D-787): a rider's run list order for one business day (the errands' ids, first to last); one per rider and day. */
export const laundryRunOrders = table(
  "laundry_run_orders",
  {
    _id: idPk(),
    riderId: idRef().notNull(),
    /** The business day, YYYY-MM-DD. */
    day: varchar({ length: 10 }).notNull(),
    errandIds: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("laundry_run_orders_rider_day_key").on(t.riderId, t.day),
    check("laundry_run_orders_day_check", sql`${t.day} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check("laundry_run_orders_ids_check", sql`jsonb_typeof(${t.errandIds}) = 'array' and jsonb_array_length(${t.errandIds}) <= 200`),
    foreignKey({ name: "laundry_run_orders_rider_id_fkey", columns: [t.riderId], foreignColumns: [laundryRiders._id] }),
  ],
);
