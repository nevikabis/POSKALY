import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, jsonb, numeric, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, rate, table, timestamps } from "../columns";
import { appointments } from "./appointments";
import { locations, products } from "./catalog";
import { employees } from "./hr";
import { users as staff } from "./identity";
import { customers } from "./parties";
import { saleLines, saleReturns, sales } from "./sales";

/**
 * BT T3 Clinic (D-756; docs/business-types/06-clinic.md): a patient's clinical record, the lab and the doctors' settlement.
 *
 * - `clinical_encounters`: one visit's record (one per appointment; a walk-in's has none): the complaint and vitals the nurse
 *   or doctor takes, the doctor's diagnosis, note, plan, follow-up date, referral and prescription (its lines as JSON).
 *   Open until the doctor signs it; a signed record is changed only by an amendment, and every save, sign, amendment and void
 *   is a row of `clinical_record_revisions` (append-only, the record before and after).
 * - `lab_orders` / `lab_order_items`: the tests a doctor (or the desk, for an outside prescription) orders for a patient, each
 *   a lab-test service at its price then. An item is billed once: the till's sale names the order and the sale's transaction
 *   writes `sale_id` on the items it charged (never twice). The lab collects, results (text and an optional stored PDF) and
 *   releases; the release texts the patient.
 * - `doctor_settlements`: a doctor's month closed: what their consultations and the tests they ordered billed, the refunds
 *   given in the month, their share by the profile's rates and what the clinic keeps (billed − refunds = share + retained).
 *   Closed, then paid; a void one lets the month be closed again. The figures are frozen at closing.
 *
 * Rows are voided or closed, never deleted.
 */

export const ENCOUNTER_STATUSES = ["open", "signed", "void"] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];
export const RECORD_REVISION_KINDS = ["vitals", "note", "sign", "amend", "void"] as const;
export type RecordRevisionKind = (typeof RECORD_REVISION_KINDS)[number];
export const LAB_ORDER_STATUSES = ["open", "completed", "cancelled"] as const;
export type LabOrderStatus = (typeof LAB_ORDER_STATUSES)[number];
export const LAB_ITEM_STATUSES = ["ordered", "collected", "resulted", "released", "cancelled"] as const;
export type LabItemStatus = (typeof LAB_ITEM_STATUSES)[number];
export const DOCTOR_SETTLEMENT_STATUSES = ["closed", "paid", "void"] as const;
export type DoctorSettlementStatus = (typeof DOCTOR_SETTLEMENT_STATUSES)[number];

/** One medicine of a visit's prescription; `productId` when it is one the shop sells, free text otherwise. */
export interface PrescriptionLineJson {
  medicine: string;
  productId: string | null;
  dose: string | null;
  /** "1+0+1", "every 8 hours". */
  frequency: string | null;
  durationDays: number | null;
  instructions: string | null;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const clinicalEncounters = table(
  "clinical_encounters",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    appointmentId: idRef(),
    locationId: idRef().notNull(),
    /** The doctor who sees the patient (the appointment's); null until one is named. */
    doctorEmployeeId: idRef(),
    status: text().$type<EncounterStatus>().notNull().default("open"),
    visitAt: at().notNull().defaultNow(),
    // Taken by the nurse or the doctor (`clinic.vitals`).
    complaint: varchar({ length: 1000 }),
    bpSystolic: smallint(),
    bpDiastolic: smallint(),
    pulse: smallint(),
    temperatureC: numeric({ precision: 4, scale: 1, mode: "number" }),
    weightKg: numeric({ precision: 6, scale: 2, mode: "number" }),
    vitalsBy: idRef(),
    vitalsAt: at(),
    // The doctor's (`clinic.notes`).
    diagnosis: varchar({ length: 1000 }),
    note: varchar({ length: 4000 }),
    plan: varchar({ length: 2000 }),
    followUpOn: date({ mode: "string" }),
    referral: varchar({ length: 500 }),
    /** The medicines, saved whole with the note (each change kept by its revision). */
    prescription: jsonb().$type<PrescriptionLineJson[]>().notNull().default(sql`'[]'::jsonb`),
    noteBy: idRef(),
    noteAt: at(),
    signedBy: idRef(),
    signedAt: at(),
    voidedBy: idRef(),
    voidedAt: at(),
    voidReason: varchar({ length: 200 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("clinical_encounters_appointment_key").on(t.appointmentId).where(sql`${t.appointmentId} is not null and ${t.status} <> 'void'`),
    index("clinical_encounters_customer_visit_idx").on(t.customerId, t.visitAt.desc().nullsFirst()),
    index("clinical_encounters_doctor_visit_idx").on(t.doctorEmployeeId, t.visitAt.desc().nullsFirst()).where(sql`${t.doctorEmployeeId} is not null`),
    check("clinical_encounters_status_check", oneOf(t.status, ENCOUNTER_STATUSES)),
    check("clinical_encounters_signed_check", sql`(${t.status} = 'open') or (${t.status} = 'void') or (${t.signedAt} is not null and ${t.signedBy} is not null)`),
    check(
      "clinical_encounters_vitals_check",
      sql`coalesce(${t.bpSystolic}, 100) between 30 and 300 and coalesce(${t.bpDiastolic}, 60) between 10 and 200 and coalesce(${t.pulse}, 70) between 10 and 300 and coalesce(${t.temperatureC}, 37) between 25 and 45 and coalesce(${t.weightKg}, 1) between 0.2 and 500`,
    ),
    foreignKey({ name: "clinical_encounters_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "clinical_encounters_appointment_id_fkey", columns: [t.appointmentId], foreignColumns: [appointments._id] }),
    foreignKey({ name: "clinical_encounters_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "clinical_encounters_doctor_employee_id_fkey", columns: [t.doctorEmployeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "clinical_encounters_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

/** What a record looked like before and after one change (append-only). */
export interface ClinicalSnapshotJson {
  [field: string]: unknown;
}

export const clinicalRecordRevisions = table(
  "clinical_record_revisions",
  {
    _id: idPk(),
    encounterId: idRef().notNull(),
    revision: integer().notNull(),
    kind: text().$type<RecordRevisionKind>().notNull(),
    actorUserId: idRef(),
    actorName: varchar({ length: 200 }).notNull(),
    reason: varchar({ length: 200 }),
    before: jsonb().$type<ClinicalSnapshotJson>(),
    after: jsonb().$type<ClinicalSnapshotJson>().notNull(),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("clinical_record_revisions_key").on(t.encounterId, t.revision),
    check("clinical_record_revisions_kind_check", oneOf(t.kind, RECORD_REVISION_KINDS)),
    foreignKey({ name: "clinical_record_revisions_encounter_id_fkey", columns: [t.encounterId], foreignColumns: [clinicalEncounters._id] }),
  ],
);

export const labOrders = table(
  "lab_orders",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    encounterId: idRef(),
    /** The doctor who asked for the tests (their settlement's lab share); null: an outside prescription at the desk. */
    orderedByEmployeeId: idRef(),
    status: text().$type<LabOrderStatus>().notNull().default("open"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("lab_orders_customer_idx").on(t.customerId, t.createdAt.desc().nullsFirst()),
    index("lab_orders_encounter_idx").on(t.encounterId).where(sql`${t.encounterId} is not null`),
    index("lab_orders_open_idx").on(t.locationId, t.createdAt).where(sql`${t.status} = 'open'`),
    check("lab_orders_status_check", oneOf(t.status, LAB_ORDER_STATUSES)),
    foreignKey({ name: "lab_orders_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "lab_orders_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "lab_orders_encounter_id_fkey", columns: [t.encounterId], foreignColumns: [clinicalEncounters._id] }),
    foreignKey({ name: "lab_orders_ordered_by_employee_id_fkey", columns: [t.orderedByEmployeeId], foreignColumns: [employees._id] }),
  ],
);

export const labOrderItems = table(
  "lab_order_items",
  {
    _id: idPk(),
    orderId: idRef().notNull(),
    position: smallint().notNull(),
    /** The lab test: a service of the shop (its price is the test's fee). */
    productId: idRef().notNull(),
    name: varchar({ length: 300 }).notNull(),
    price: money().notNull(),
    status: text().$type<LabItemStatus>().notNull().default("ordered"),
    /** The sale that charged it; written once, in that sale's transaction. */
    saleId: idRef(),
    billedAt: at(),
    /** CLN-B (D-942): the sale line that charged it (a return of that line refunds it); null on items billed before. */
    saleLineId: idRef(),
    /** CLN-B (D-942): a return took the charge back: the lab neither results nor releases it (409). */
    refundedAt: at(),
    /** The return that refunded it. */
    refundId: idRef(),
    collectedAt: at(),
    collectedBy: idRef(),
    resultText: varchar({ length: 4000 }),
    /** A stored PDF of the report (files). */
    resultFileId: idRef(),
    resultedAt: at(),
    resultedBy: idRef(),
    releasedAt: at(),
    releasedBy: idRef(),
    /** When the patient was texted that the report is ready. */
    notifiedAt: at(),
    cancelledAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("lab_order_items_position_key").on(t.orderId, t.position),
    index("lab_order_items_sale_idx").on(t.saleId).where(sql`${t.saleId} is not null`),
    index("lab_order_items_status_idx").on(t.status).where(sql`${t.status} in ('ordered', 'collected', 'resulted')`),
    check("lab_order_items_status_check", oneOf(t.status, LAB_ITEM_STATUSES)),
    check("lab_order_items_price_check", sql`${t.price} >= 0`),
    check("lab_order_items_billed_check", sql`(${t.saleId} is null) = (${t.billedAt} is null)`),
    check("lab_order_items_refunded_check", sql`${t.refundedAt} is null or ${t.saleId} is not null`),
    check("lab_order_items_result_check", sql`${t.status} not in ('resulted', 'released') or (${t.resultedAt} is not null and (${t.resultText} is not null or ${t.resultFileId} is not null))`),
    foreignKey({ name: "lab_order_items_order_id_fkey", columns: [t.orderId], foreignColumns: [labOrders._id] }),
    foreignKey({ name: "lab_order_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "lab_order_items_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "lab_order_items_sale_line_id_fkey", columns: [t.saleLineId], foreignColumns: [saleLines._id] }),
    foreignKey({ name: "lab_order_items_refund_id_fkey", columns: [t.refundId], foreignColumns: [saleReturns._id] }),
  ],
);

/** One line of a settlement as it was closed: a sale line (or its refund) counted for the doctor. */
export interface SettlementLineJson {
  kind: "consultation" | "lab";
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  name: string;
  /** Billed in the month (0 for a refund of an earlier month's sale). */
  billed: number;
  /** Refunded in the month. */
  refunded: number;
  share: number;
}

export const doctorSettlements = table(
  "doctor_settlements",
  {
    _id: idPk(),
    employeeId: idRef().notNull(),
    /** The month's first day on the business's clock (`2026-12-01`). */
    month: date({ mode: "string" }).notNull(),
    consultationBilled: money().notNull(),
    labBilled: money().notNull(),
    refunds: money().notNull(),
    share: money().notNull(),
    retained: money().notNull(),
    consultationRate: rate().notNull(),
    labRate: rate().notNull(),
    lines: jsonb().$type<SettlementLineJson[]>().notNull(),
    status: text().$type<DoctorSettlementStatus>().notNull().default("closed"),
    closedBy: idRef(),
    closedAt: at().notNull().defaultNow(),
    paidBy: idRef(),
    paidAt: at(),
    paidReference: varchar({ length: 120 }),
    voidedBy: idRef(),
    voidedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("doctor_settlements_month_key").on(t.employeeId, t.month).where(sql`${t.status} <> 'void'`),
    check("doctor_settlements_status_check", oneOf(t.status, DOCTOR_SETTLEMENT_STATUSES)),
    check("doctor_settlements_balance_check", sql`${t.consultationBilled} + ${t.labBilled} - ${t.refunds} = ${t.share} + ${t.retained}`),
    check("doctor_settlements_paid_check", sql`${t.status} <> 'paid' or ${t.paidAt} is not null`),
    foreignKey({ name: "doctor_settlements_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
  ],
);
