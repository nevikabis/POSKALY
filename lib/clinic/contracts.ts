import * as z from "zod";
import { component } from "@/lib/port-shims/contracts";
import { CREATED_OR_REPLAYED, defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money, Rate } from "@/lib/port-shims/contracts";

/**
 * BT T3 Clinic (D-756; docs/business-types/06-clinic.md): a clinic's clinical record, lab and doctors' settlement, the
 * `clinic` API module.
 *
 * Plan feature `clinic.records` (type-only: a clinic's shop and no other), below the module `appointments`. Permissions:
 * `clinic.view_records` (read a patient's record, the timeline, the edit history), `clinic.record_vitals` (complaint and
 * vitals), `clinic.write_notes` (the doctor's part: note, prescription, sign, amend, void), `clinic.order_tests`,
 * `clinic.lab_results` (the lab's work list), `clinic.settlements` (the doctors' months).
 *
 * Every write of a visit sends the `version` it read (409 when someone else saved first). Money as decimal strings,
 * instants in UTC, days as `YYYY-MM-DD`, months as `YYYY-MM`.
 */

const MODULE = "appointments";
const FEATURE = "clinic.records";
const MEMBER = ["member"] as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Not a day (YYYY-MM-DD)");
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Not a month (YYYY-MM)");
const Reason = z.string().trim().min(1).max(200);

type Key = "clinic.view_records" | "clinic.record_vitals" | "clinic.write_notes" | "clinic.order_tests" | "clinic.lab_results" | "clinic.settlements";
const gate = (permission: Key | readonly [Key, ...Key[]], action: string, preset: "browse" | "moderate" = "moderate") =>
  ({ module: MODULE, feature: FEATURE, auth: MEMBER, permission, rateLimit: { action: `clinic:${action}`, preset }, tags: ["clinic"] }) as const;

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────

const PrescriptionLineSchema = z.object({
  medicine: z.string().trim().min(1).max(160),
  productId: IdSchema.nullable().describe("The shop's product when it is one it sells."),
  dose: z.string().trim().max(60).nullable(),
  frequency: z.string().trim().max(60).nullable().describe('"1+0+1", "every 8 hours".'),
  durationDays: z.number().int().min(1).max(3650).nullable(),
  instructions: z.string().trim().max(200).nullable(),
});

export const ClinicalVisitSchema = component(
  "ClinicalVisit",
  z.object({
    id: IdSchema,
    customerId: IdSchema,
    customerName: z.string(),
    appointmentId: IdSchema.nullable(),
    appointmentNumber: z.string().nullable(),
    locationId: IdSchema,
    doctorEmployeeId: IdSchema.nullable(),
    doctorName: z.string().nullable(),
    status: z.enum(["open", "signed", "void"]).describe("`open` until the doctor signs; a signed record changes only by an amendment."),
    visitAt: InstantSchema,
    complaint: z.string().nullable(),
    vitals: z.object({
      bpSystolic: z.number().int().nullable(),
      bpDiastolic: z.number().int().nullable(),
      pulse: z.number().int().nullable(),
      temperatureC: z.number().nullable(),
      weightKg: z.number().nullable(),
      by: z.string().nullable().describe("Who took them."),
      at: InstantSchema.nullable(),
    }),
    diagnosis: z.string().nullable(),
    note: z.string().nullable(),
    plan: z.string().nullable(),
    followUpOn: Day.nullable(),
    referral: z.string().nullable(),
    prescription: z.array(PrescriptionLineSchema),
    noteBy: z.string().nullable(),
    noteAt: InstantSchema.nullable(),
    signedBy: z.string().nullable(),
    signedAt: InstantSchema.nullable(),
    voidedAt: InstantSchema.nullable(),
    voidReason: z.string().nullable(),
    version: z.number().int().describe("Send it back with a change."),
  }),
  "BT T3 Clinic (D-756): one visit's clinical record: the nurse's complaint and vitals, the doctor's diagnosis, note, plan, follow-up, referral and prescription.",
);

const VitalsBody = z.object({
  complaint: z.string().max(1000).nullable().optional(),
  bpSystolic: z.number().int().min(30).max(300).nullable().optional(),
  bpDiastolic: z.number().int().min(10).max(200).nullable().optional(),
  pulse: z.number().int().min(10).max(300).nullable().optional(),
  temperatureC: z.number().min(25).max(45).nullable().optional().describe("°C."),
  weightKg: z.number().min(0.2).max(500).nullable().optional(),
});

const NoteBody = z.object({
  diagnosis: z.string().max(1000).nullable().optional(),
  note: z.string().max(4000).nullable().optional(),
  plan: z.string().max(2000).nullable().optional(),
  followUpOn: Day.nullable().optional(),
  referral: z.string().max(500).nullable().optional(),
  prescription: z.array(PrescriptionLineSchema.partial({ productId: true, dose: true, frequency: true, durationDays: true, instructions: true })).max(30).optional().describe("Saved whole: the lines replace the old ones."),
});

const RevisionSchema = z.object({
  revision: z.number().int(),
  kind: z.enum(["vitals", "note", "sign", "amend", "void"]),
  actorName: z.string(),
  reason: z.string().nullable(),
  at: InstantSchema,
  changes: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })).describe("Each field the change altered, before and after."),
});

const LabItemSchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  name: z.string(),
  price: Money,
  status: z.enum(["ordered", "collected", "resulted", "released", "cancelled"]),
  billed: z.boolean(),
  saleId: IdSchema.nullable(),
  collectedAt: InstantSchema.nullable(),
  resultText: z.string().nullable().describe("Null for someone who may not read results (the desk)."),
  resultFileId: IdSchema.nullable().describe("The report PDF (`GET /api/v1/clinic/lab-items/:id/report`)."),
  resultedAt: InstantSchema.nullable(),
  resultedBy: z.string().nullable(),
  releasedAt: InstantSchema.nullable(),
  notifiedAt: InstantSchema.nullable().describe("When a text telling the patient it is ready was queued (CLN-B, D-942: never when none went, as with SMS off)."),
  refunded: z.boolean().describe("CLN-B (D-942): a return took the charge back; result and release answer 409 (`details.reason` refunded)."),
  refundedAt: InstantSchema.nullable(),
});

const LabOrderShape = z.object({
  id: IdSchema,
  customerId: IdSchema,
  customerName: z.string(),
  locationId: IdSchema,
  encounterId: IdSchema.nullable(),
  orderedByEmployeeId: IdSchema.nullable(),
  orderedByName: z.string().nullable(),
  status: z.enum(["open", "completed", "cancelled"]),
  note: z.string().nullable(),
  createdAt: InstantSchema,
  tests: z.array(LabItemSchema),
  unbilled: Money.describe("What the tests not yet billed come to."),
});

export const LabOrderSchema = component("LabOrder", LabOrderShape, "BT T3 Clinic (D-756): tests ordered for a patient, each billed once, resulted and released.");

const SettlementLineSchema = z.object({
  kind: z.enum(["consultation", "lab"]),
  saleId: IdSchema,
  saleNumber: z.string(),
  saleLineId: IdSchema,
  name: z.string(),
  billed: Money.describe("Billed in the month (0 for a refund of an earlier month's sale)."),
  refunded: Money.describe("Refunded in the month."),
  share: Money,
  soldAt: InstantSchema.nullable(),
});

const SettlementSchema = z.object({
  id: IdSchema,
  employeeId: IdSchema,
  doctorName: z.string(),
  month: Month,
  consultationBilled: Money,
  labBilled: Money,
  refunds: Money,
  share: Money,
  retained: Money,
  status: z.enum(["closed", "paid", "void"]),
  closedAt: InstantSchema,
  paidAt: InstantSchema.nullable(),
  paidReference: z.string().nullable(),
});

export const DoctorStatementSchema = component(
  "DoctorStatement",
  z.object({
    employeeId: IdSchema,
    doctorName: z.string(),
    month: Month,
    consultationRate: Rate,
    labRate: Rate,
    consultationBilled: Money,
    labBilled: Money,
    refunds: Money,
    share: Money.describe("Σ (billed − refunded) × rate, per line."),
    retained: Money.describe("What the clinic keeps: billed − refunds − share."),
    lines: z.array(SettlementLineSchema),
    settlement: SettlementSchema.nullable().describe("The month's closing (not void), when there is one: its figures are frozen."),
  }),
  "BT T3 Clinic (D-756): a doctor's month: their consultations and the tests they ordered, the refunds, their share and what the clinic keeps.",
);

export const TimelineEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("visit"), at: InstantSchema, visit: ClinicalVisitSchema, revisions: z.number().int(), lastChangedAt: InstantSchema.nullable() }),
  z.object({ kind: z.literal("lab"), at: InstantSchema, order: LabOrderSchema }),
  z.object({ kind: z.literal("appointment"), at: InstantSchema, appointment: z.object({ id: IdSchema, number: z.string(), status: z.string(), services: z.array(z.string()), locationId: IdSchema }) }),
  z.object({ kind: z.literal("bill"), at: InstantSchema, bill: z.object({ saleId: IdSchema, number: z.string(), total: Money, status: z.string(), locationId: IdSchema }) }),
]);

// ── Visits ────────────────────────────────────────────────────────────────────────────────────

export const clinicVisitsOpenContract = defineRoute({
  id: "clinic.visits.open",
  method: "POST",
  path: "/api/v1/clinic/visits",
  ...gate(["clinic.record_vitals", "clinic.write_notes"], "visit-open"),
  body: z.union([z.object({ appointmentId: IdSchema }), z.object({ customerId: IdSchema, locationId: IdSchema, doctorEmployeeId: IdSchema.nullable().optional() })]),
  summary: "Open a visit's record",
  description: "For an appointment (confirmed, checked in, started or completed): one record each; asking again answers it (200). For a walk-in: the patient, the branch and the doctor if known (201).",
  status: CREATED_OR_REPLAYED,
  response: ClinicalVisitSchema,
});

export const clinicVisitsListContract = defineRoute({
  id: "clinic.visits.list",
  method: "GET",
  path: "/api/v1/clinic/visits",
  ...gate("clinic.view_records", "visits", "browse"),
  querystring: z.object({ locationId: IdSchema.optional(), doctorEmployeeId: IdSchema.optional() }),
  summary: "Open visits",
  description: "Records not yet signed, newest first: the clinic's work list (at most 200).",
  response: z.object({ items: z.array(ClinicalVisitSchema) }),
});

export const clinicVisitsGetContract = defineRoute({
  id: "clinic.visits.get",
  method: "GET",
  path: "/api/v1/clinic/visits/:id",
  ...gate("clinic.view_records", "visit", "browse"),
  params: IdParams,
  summary: "One visit's record",
  response: ClinicalVisitSchema,
});

export const clinicVisitOfAppointmentContract = defineRoute({
  id: "clinic.visits.ofAppointment",
  method: "GET",
  path: "/api/v1/clinic/appointments/:id/visit",
  ...gate("clinic.view_records", "visit", "browse"),
  params: IdParams,
  summary: "An appointment's visit record",
  response: z.object({ visit: ClinicalVisitSchema.nullable() }),
});

export const clinicVisitVitalsContract = defineRoute({
  id: "clinic.visits.vitals",
  method: "PUT",
  path: "/api/v1/clinic/visits/:id/vitals",
  ...gate("clinic.record_vitals", "visit-write"),
  params: IdParams,
  body: VitalsBody.extend({ version: z.number().int().min(1) }),
  summary: "Save the complaint and vitals",
  description: "An open record only (409 once signed: amend it). Both blood pressures or neither; the diastolic below the systolic.",
  response: ClinicalVisitSchema,
});

export const clinicVisitNoteContract = defineRoute({
  id: "clinic.visits.note",
  method: "PUT",
  path: "/api/v1/clinic/visits/:id/note",
  ...gate("clinic.write_notes", "visit-write"),
  params: IdParams,
  body: NoteBody.extend({ version: z.number().int().min(1) }),
  summary: "Save the doctor's note and prescription",
  description: "An open record only. The diagnosis, note, plan, follow-up day, referral and the prescription, saved whole.",
  response: ClinicalVisitSchema,
});

export const clinicVisitSignContract = defineRoute({
  id: "clinic.visits.sign",
  method: "POST",
  path: "/api/v1/clinic/visits/:id/sign",
  ...gate("clinic.write_notes", "visit-write"),
  params: IdParams,
  body: z.object({ version: z.number().int().min(1) }),
  summary: "Sign a visit's record",
  description: "It needs a diagnosis or a note (400). Signed, the record changes only by an amendment.",
  response: ClinicalVisitSchema,
});

export const clinicVisitAmendContract = defineRoute({
  id: "clinic.visits.amend",
  method: "POST",
  path: "/api/v1/clinic/visits/:id/amend",
  ...gate("clinic.write_notes", "visit-write"),
  params: IdParams,
  body: z.object({ version: z.number().int().min(1), reason: Reason, vitals: VitalsBody.optional(), note: NoteBody.optional() }),
  summary: "Amend a signed record",
  description: "A signed record only, with a reason; the vitals, the note or both, each part given whole. The history keeps what it said before.",
  response: ClinicalVisitSchema,
});

export const clinicVisitVoidContract = defineRoute({
  id: "clinic.visits.void",
  method: "POST",
  path: "/api/v1/clinic/visits/:id/void",
  ...gate("clinic.write_notes", "visit-write"),
  params: IdParams,
  body: z.object({ version: z.number().int().min(1), reason: Reason }),
  summary: "Void a record written in error",
  description: "With a reason. The appointment may then have a new record; the voided one stays in the history.",
  response: ClinicalVisitSchema,
});

export const clinicVisitRevisionsContract = defineRoute({
  id: "clinic.visits.revisions",
  method: "GET",
  path: "/api/v1/clinic/visits/:id/revisions",
  ...gate("clinic.view_records", "visit", "browse"),
  params: IdParams,
  summary: "A record's edit history",
  description: "Every save, signature, amendment and void, oldest first, with who, when, why and what changed.",
  response: z.object({ items: z.array(RevisionSchema) }),
});

export const clinicPatientTimelineContract = defineRoute({
  id: "clinic.patients.timeline",
  method: "GET",
  path: "/api/v1/clinic/patients/:id/timeline",
  ...gate("clinic.view_records", "timeline", "browse"),
  params: IdParams,
  summary: "A patient's medical record",
  description: "Newest first: each visit (with how often its record changed), each lab order with its results, each appointment without a record and each bill. The person's branches only.",
  response: z.object({ patient: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable() }), entries: z.array(TimelineEntrySchema) }),
});

// CLN-C (D-943): the patient's card wherever a doctor works, and the printed prescription's header.
export const PatientCardSchema = component(
  "PatientCard",
  z.object({
    id: IdSchema,
    name: z.string(),
    phone: z.string().nullable(),
    dateOfBirth: z.string().nullable().describe("`YYYY-MM-DD`, or `YYYY` alone when only the age was told."),
    sex: z.enum(["female", "male", "other"]).nullable(),
    bloodGroup: z.string().nullable().describe("A+, A-, B+, B-, AB+, AB-, O+ or O-."),
    allergies: z.string().nullable(),
    conditions: z.string().nullable().describe("Long-term conditions (diabetes, asthma)."),
    emergencyName: z.string().nullable(),
    emergencyPhone: z.string().nullable(),
  }),
  "CLN-C (D-943): what everyone who works with a patient must see first: allergies and long-term conditions (a warning), the day of birth and sex, the blood group and an emergency contact. Clinical data: never in the Activity log.",
);

const CARD_READERS = ["clinic.view_records", "clinic.record_vitals", "clinic.write_notes", "clinic.order_tests", "clinic.lab_results"] as const;

export const clinicPatientCardContract = defineRoute({
  id: "clinic.patients.card",
  method: "GET",
  path: "/api/v1/clinic/patients/:id/card",
  ...gate(CARD_READERS, "patient", "browse"),
  params: IdParams,
  summary: "A patient's card",
  description: "Allergies, long-term conditions, day of birth, sex, blood group and emergency contact, from the customer's patient details. Every branch: a customer is one list.",
  response: PatientCardSchema,
});

export const clinicVisitPrescriptionSheetContract = defineRoute({
  id: "clinic.visits.prescriptionSheet",
  method: "GET",
  path: "/api/v1/clinic/visits/:id/prescription-sheet",
  ...gate("clinic.view_records", "visit", "browse"),
  params: IdParams,
  summary: "What a visit's printed prescription needs",
  description: "The branch's name, address and phone; the doctor's name, specialty, degrees and registration (from the doctor profile); the patient's card; the tests ordered at the visit (not cancelled).",
  response: z.object({
    branch: z.object({ name: z.string(), address: z.string().nullable(), phone: z.string().nullable() }),
    doctor: z.object({ name: z.string(), specialty: z.string().nullable(), degrees: z.string().nullable(), registrationNo: z.string().nullable() }).nullable(),
    patient: PatientCardSchema,
    tests: z.array(z.string()),
  }),
});

// ── Lab ───────────────────────────────────────────────────────────────────────────────────────

const LAB_READERS = ["clinic.order_tests", "clinic.lab_results", "clinic.view_records"] as const;

export const clinicLabOrdersListContract = defineRoute({
  id: "clinic.labOrders.list",
  method: "GET",
  path: "/api/v1/clinic/lab-orders",
  ...gate(LAB_READERS, "lab", "browse"),
  querystring: z.object({ state: z.enum(["open", "unbilled", "all"]).optional(), customerId: IdSchema.optional(), encounterId: IdSchema.optional(), locationId: IdSchema.optional() }),
  summary: "Lab orders",
  description: "Newest first (at most 200): `open` is the lab's work list, `unbilled` what the desk has still to charge.",
  response: z.object({ items: z.array(LabOrderSchema) }),
});

export const clinicLabOrdersCreateContract = defineRoute({
  id: "clinic.labOrders.create",
  method: "POST",
  path: "/api/v1/clinic/lab-orders",
  ...gate("clinic.order_tests", "lab-write"),
  body: z.object({
    encounterId: IdSchema.nullable().optional().describe("From a visit: its patient, branch and doctor."),
    customerId: IdSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    orderedByEmployeeId: IdSchema.nullable().optional().describe("The doctor who asked (their settlement's lab share)."),
    tests: z.array(IdSchema).min(1).max(40).describe("Lab-test services of the shop, each at its price now."),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Order lab tests",
  status: 201,
  response: LabOrderSchema,
});

export const clinicLabOrdersGetContract = defineRoute({
  id: "clinic.labOrders.get",
  method: "GET",
  path: "/api/v1/clinic/lab-orders/:id",
  ...gate(LAB_READERS, "lab", "browse"),
  params: IdParams,
  summary: "One lab order",
  response: LabOrderSchema,
});

const LabCartSchema = z.object({
  labOrderId: IdSchema.describe("The first order of the cart."),
  labOrderIds: z.array(IdSchema).describe("CLN-B (D-942): every order the cart's tests come from; the sale hook bills them all (lib/appointments/sale-hooks.ts)."),
  customerId: IdSchema,
  locationId: IdSchema,
  lines: z.array(z.object({ labOrderId: IdSchema, labOrderItemId: IdSchema, productId: IdSchema, name: z.string(), qty: z.literal(1), unitPrice: Money })),
});

export const clinicLabOrderCartContract = defineRoute({
  id: "clinic.labOrders.cart",
  method: "GET",
  path: "/api/v1/clinic/lab-orders/:id/cart",
  ...gate("clinic.order_tests", "lab", "browse"),
  params: IdParams,
  summary: "The unbilled tests as the till's cart",
  description: "The till sells them to the order's patient; the sale's transaction bills each test once (the sale hook). 409 when nothing is left to bill.",
  response: LabCartSchema,
});

export const clinicLabPatientCartContract = defineRoute({
  id: "clinic.labCart.patient",
  method: "GET",
  path: "/api/v1/clinic/lab-cart",
  ...gate("clinic.order_tests", "lab", "browse"),
  querystring: z.object({ customerId: IdSchema, locationId: IdSchema.optional(), encounterId: IdSchema.optional().describe("Only the tests of this visit (\"Bill the visit\").") }),
  summary: "A patient's unbilled tests as one till cart",
  description:
    "CLN-B (D-942): one bill per patient: every unbilled test of the patient at a branch (the first order's branch when none is named), oldest order first, each line naming its order. The till sells them to the patient and the sale hook bills each test once across the orders (one billed meanwhile is skipped). 409 when nothing is left to bill.",
  response: LabCartSchema,
});

export const clinicLabTestsContract = defineRoute({
  id: "clinic.labTests.list",
  method: "GET",
  path: "/api/v1/clinic/lab-tests",
  ...gate("clinic.order_tests", "lab", "browse"),
  summary: "What a test may be ordered from",
  description: "CLN-B (D-942): the shop's active services (at most 300), those filed under a lab category (\"Lab test\", \"Laboratory\", \"Pathology\", \"Diagnostics\", or below one) first, then the others; each by name.",
  response: z.object({ items: z.array(z.object({ id: IdSchema, name: z.string(), price: Money, lab: z.boolean().describe("Filed under a lab category: offered first.") })) }),
});

export const clinicLabOrderReleaseContract = defineRoute({
  id: "clinic.labOrders.release",
  method: "POST",
  path: "/api/v1/clinic/lab-orders/:id/release",
  ...gate("clinic.lab_results", "lab-write"),
  params: IdParams,
  body: z.object({ itemIds: z.array(IdSchema).min(1).max(40).optional().describe("None: every resulted test of the order.") }),
  summary: "Release results to the patient",
  description:
    "Resulted tests only; a test with a fee once billed (409 `details.reason` not_billed), a refunded one never (409 `details.reason` refunded). The patient is texted once that the report is ready; CLN-B (D-942): `texted` says whether a text was really queued (`textNote`: sent, queued, sms_off, no_phone, failed) and only then is `notifiedAt` written.",
  response: LabOrderShape.extend({ texted: z.boolean(), textNote: z.enum(["sent", "queued", "sms_off", "no_phone", "failed", "none"]) }),
});

export const clinicLabItemCollectContract = defineRoute({
  id: "clinic.labItems.collect",
  method: "POST",
  path: "/api/v1/clinic/lab-items/:id/collect",
  ...gate("clinic.lab_results", "lab-write"),
  params: IdParams,
  body: z.object({}).optional(),
  summary: "Mark a sample collected",
  response: LabOrderSchema,
});

export const clinicLabItemResultContract = defineRoute({
  id: "clinic.labItems.result",
  method: "PUT",
  path: "/api/v1/clinic/lab-items/:id/result",
  ...gate("clinic.lab_results", "lab-write"),
  params: IdParams,
  body: z.object({ resultText: z.string().max(4000).nullable().optional(), resultFileId: IdSchema.nullable().optional().describe("A stored PDF (`POST /api/v1/files/uploads`).") }),
  summary: "Enter a test's result",
  description: "Text, a report PDF or both; again until released.",
  response: LabOrderSchema,
});

export const clinicLabItemCancelContract = defineRoute({
  id: "clinic.labItems.cancel",
  method: "POST",
  path: "/api/v1/clinic/lab-items/:id/cancel",
  ...gate("clinic.order_tests", "lab-write"),
  params: IdParams,
  body: z.object({}).optional(),
  summary: "Cancel a test not yet billed",
  description: "409 once billed: a billed test comes back only as a refund of its sale.",
  response: LabOrderSchema,
});

export const clinicLabItemReportContract = defineRoute({
  id: "clinic.labItems.report",
  method: "GET",
  path: "/api/v1/clinic/lab-items/:id/report",
  ...gate(["clinic.lab_results", "clinic.view_records"], "lab", "browse"),
  params: IdParams,
  summary: "A test's report PDF",
  description: "A 15-minute signed download.",
  response: z.object({ url: z.string(), expiresAt: InstantSchema.nullable() }),
});

// ── Doctors' settlement ───────────────────────────────────────────────────────────────────────

export const clinicSettlementsMonthContract = defineRoute({
  id: "clinic.settlements.month",
  method: "GET",
  path: "/api/v1/clinic/settlements",
  ...gate("clinic.settlements", "settlements", "browse"),
  querystring: z.object({ month: Month }),
  summary: "Every doctor's month",
  response: z.object({ items: z.array(DoctorStatementSchema) }),
});

export const clinicSettlementStatementContract = defineRoute({
  id: "clinic.settlements.statement",
  method: "GET",
  path: "/api/v1/clinic/settlements/doctors/:employeeId",
  ...gate("clinic.settlements", "settlements", "browse"),
  params: z.object({ employeeId: IdSchema }),
  querystring: z.object({ month: Month }),
  summary: "A doctor's statement for a month",
  response: DoctorStatementSchema,
});

export const clinicSettlementCloseContract = defineRoute({
  id: "clinic.settlements.close",
  method: "POST",
  path: "/api/v1/clinic/settlements/doctors/:employeeId/close",
  ...gate("clinic.settlements", "settlements-write"),
  params: z.object({ employeeId: IdSchema }),
  body: z.object({ month: Month }),
  summary: "Close a doctor's month",
  description: "Freezes the statement as it stands (409 when the month is closed already). A later refund comes off the next month.",
  status: 201,
  response: SettlementSchema,
});

export const clinicSettlementPayContract = defineRoute({
  id: "clinic.settlements.pay",
  method: "POST",
  path: "/api/v1/clinic/settlements/:id/pay",
  ...gate("clinic.settlements", "settlements-write"),
  params: IdParams,
  body: z.object({ reference: z.string().max(120).nullable().optional() }),
  summary: "Mark a closed month paid",
  response: SettlementSchema,
});

export const clinicSettlementVoidContract = defineRoute({
  id: "clinic.settlements.void",
  method: "POST",
  path: "/api/v1/clinic/settlements/:id/void",
  ...gate("clinic.settlements", "settlements-write"),
  params: IdParams,
  body: z.object({}).optional(),
  summary: "Void a closing not yet paid",
  description: "The month may then be closed again; a paid one stands (409).",
  response: SettlementSchema,
});

export const CLINIC_CONTRACTS = [
  clinicVisitsOpenContract,
  clinicVisitsListContract,
  clinicVisitsGetContract,
  clinicVisitOfAppointmentContract,
  clinicVisitVitalsContract,
  clinicVisitNoteContract,
  clinicVisitSignContract,
  clinicVisitAmendContract,
  clinicVisitVoidContract,
  clinicVisitRevisionsContract,
  clinicPatientTimelineContract,
  clinicPatientCardContract,
  clinicVisitPrescriptionSheetContract,
  clinicLabOrdersListContract,
  clinicLabOrdersCreateContract,
  clinicLabOrdersGetContract,
  clinicLabOrderCartContract,
  clinicLabPatientCartContract,
  clinicLabTestsContract,
  clinicLabOrderReleaseContract,
  clinicLabItemCollectContract,
  clinicLabItemResultContract,
  clinicLabItemCancelContract,
  clinicLabItemReportContract,
  clinicSettlementsMonthContract,
  clinicSettlementStatementContract,
  clinicSettlementCloseContract,
  clinicSettlementPayContract,
  clinicSettlementVoidContract,
] as const;
