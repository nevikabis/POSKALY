import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, appointments, clinicalEncounters, clinicalRecordRevisions, customers, doctorProfiles, employees, products, type PrescriptionLineJson, type RecordRevisionKind } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertAppointmentBranch, assertId, employeeOfUser, staffIdOrNull } from "@/lib/appointments/appointment-actor";
import { assertClinicOnPlan, CLINIC_KEYS, requireClinicKey, staffNames, type ClinicActor } from "./clinic-access";

/**
 * BT T3 Clinic (D-756): one visit's clinical record (db/schema/clinical-records.ts).
 *
 * - Opened for an appointment (one each; asking again answers the same record) or for a walk-in (a patient and a branch).
 *   The doctor is the appointment's: the first of its people with a doctor profile, else its first person; a walk-in's is
 *   named, or the doctor who writes the note.
 * - Two hands: the nurse (`clinic.record_vitals`) writes the complaint and vitals; the doctor (`clinic.write_notes`) the
 *   diagnosis, note, plan, follow-up date, referral and prescription (its lines saved whole), and signs. Either needs the record open.
 * - Signed, it changes only by an amendment (`clinic.write_notes`, a reason); a mistaken record is voided with a reason.
 * - Every change is a revision (append-only): its kind, who, when, the reason, the record before and after. Each write checks
 *   the version it was read at (409 when someone else saved first).
 * - Reading (`clinic.view_records`) and nothing of it in the Activity log: a clinical note is not an operations fact.
 */

export type PrescriptionLine = PrescriptionLineJson;

export interface VitalsInput {
  complaint?: string | null;
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  pulse?: number | null;
  temperatureC?: number | null;
  weightKg?: number | null;
}

export interface NoteInput {
  diagnosis?: string | null;
  note?: string | null;
  plan?: string | null;
  followUpOn?: string | null;
  referral?: string | null;
  prescription?: PrescriptionLine[];
}

export interface EncounterView {
  id: string;
  customerId: string;
  customerName: string;
  appointmentId: string | null;
  appointmentNumber: string | null;
  locationId: string;
  doctorEmployeeId: string | null;
  doctorName: string | null;
  status: "open" | "signed" | "void";
  visitAt: Date;
  complaint: string | null;
  vitals: { bpSystolic: number | null; bpDiastolic: number | null; pulse: number | null; temperatureC: number | null; weightKg: number | null; by: string | null; at: Date | null };
  diagnosis: string | null;
  note: string | null;
  plan: string | null;
  followUpOn: string | null;
  referral: string | null;
  prescription: PrescriptionLine[];
  noteBy: string | null;
  noteAt: Date | null;
  signedBy: string | null;
  signedAt: Date | null;
  voidedAt: Date | null;
  voidReason: string | null;
  version: number;
}

export interface RevisionView {
  revision: number;
  kind: RecordRevisionKind;
  actorName: string;
  reason: string | null;
  at: Date;
  /** The fields this change altered, with their value before and after. */
  changes: Array<{ field: string; before: unknown; after: unknown }>;
}

type EncounterRow = typeof clinicalEncounters.$inferSelect;

const MAX_LINES = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const VITAL_RANGES: Record<keyof Omit<VitalsInput, "complaint">, [number, number, string]> = {
  bpSystolic: [30, 300, "30 to 300 mmHg"],
  bpDiastolic: [10, 200, "10 to 200 mmHg"],
  pulse: [10, 300, "10 to 300 a minute"],
  temperatureC: [25, 45, "25 to 45 °C"],
  weightKg: [0.2, 500, "0.2 to 500 kg"],
};
const OPENABLE = ["confirmed", "checked_in", "in_progress", "completed"];

function text(value: string | null | undefined, max: number, field: string, problems: Record<string, string[]>): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    problems[field] = ["Not text"];
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > max) problems[field] = [`At most ${max} characters`];
  return trimmed || null;
}

/** What is wrong with the vitals, by field. Pure. */
export function vitalsProblems(input: VitalsInput): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const [field, [min, max, words]] of Object.entries(VITAL_RANGES) as Array<[keyof typeof VITAL_RANGES, [number, number, string]]>) {
    const value = input[field];
    if (value === null || value === undefined) continue;
    const whole = field !== "temperatureC" && field !== "weightKg";
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) problems[field] = [words];
  }
  if ((input.bpSystolic ?? null) !== null && (input.bpDiastolic ?? null) !== null && !problems.bpSystolic && !problems.bpDiastolic && input.bpSystolic! <= input.bpDiastolic!) problems.bpDiastolic = ["Below the systolic pressure"];
  if (((input.bpSystolic ?? null) === null) !== ((input.bpDiastolic ?? null) === null)) problems.bpDiastolic ??= ["Give both pressures"];
  return problems;
}

/** What is wrong with a prescription, by field (`prescription.2.medicine`). Pure. */
export function prescriptionProblems(lines: readonly PrescriptionLine[]): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (lines.length > MAX_LINES) problems.prescription = [`At most ${MAX_LINES} medicines`];
  lines.forEach((line, index) => {
    const at = `prescription.${index}`;
    const medicine = typeof line.medicine === "string" ? line.medicine.trim() : "";
    if (!medicine) problems[`${at}.medicine`] = ["Name the medicine"];
    else if (medicine.length > 160) problems[`${at}.medicine`] = ["At most 160 characters"];
    for (const [field, max] of [["dose", 60], ["frequency", 60], ["instructions", 200]] as const) {
      const value = line[field];
      if (value !== null && value !== undefined && (typeof value !== "string" || value.trim().length > max)) problems[`${at}.${field}`] = [`At most ${max} characters`];
    }
    if (line.durationDays !== null && line.durationDays !== undefined && (!Number.isInteger(line.durationDays) || line.durationDays < 1 || line.durationDays > 3650)) problems[`${at}.durationDays`] = ["1 to 3650 days"];
  });
  return problems;
}

/** The fields two snapshots differ in. Pure. */
export function changedFields(before: Record<string, unknown> | null, after: Record<string, unknown>): Array<{ field: string; before: unknown; after: unknown }> {
  const fields = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])];
  return fields.filter((field) => JSON.stringify((before ?? {})[field] ?? null) !== JSON.stringify(after[field] ?? null)).map((field) => ({ field, before: (before ?? {})[field] ?? null, after: after[field] ?? null }));
}

function snapshotOf(row: EncounterRow): Record<string, unknown> {
  return {
    status: row.status,
    doctorEmployeeId: row.doctorEmployeeId ?? null,
    complaint: row.complaint ?? null,
    bpSystolic: row.bpSystolic ?? null,
    bpDiastolic: row.bpDiastolic ?? null,
    pulse: row.pulse ?? null,
    temperatureC: row.temperatureC ?? null,
    weightKg: row.weightKg ?? null,
    diagnosis: row.diagnosis ?? null,
    note: row.note ?? null,
    plan: row.plan ?? null,
    followUpOn: row.followUpOn ?? null,
    referral: row.referral ?? null,
    prescription: row.prescription.map((line) => ({ ...line })),
  };
}

/** Views of some records (one read each of the names), newest first as given. */
export async function encounterViews(rows: readonly EncounterRow[], executor: Executor = getDb()): Promise<EncounterView[]> {
  if (rows.length === 0) return [];
  const customerIds = [...new Set(rows.map((row) => row.customerId))];
  const appointmentIds = [...new Set(rows.flatMap((row) => (row.appointmentId ? [row.appointmentId] : [])))];
  const doctorIds = [...new Set(rows.flatMap((row) => (row.doctorEmployeeId ? [row.doctorEmployeeId] : [])))];
  const [people, numbers, doctors, displayNames, names] = await Promise.all([
    executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)),
    appointmentIds.length ? executor.select({ id: appointments._id, number: appointments.number }).from(appointments).where(inArray(appointments._id, appointmentIds)) : Promise.resolve([]),
    doctorIds.length ? executor.select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, doctorIds)) : Promise.resolve([]),
    doctorIds.length ? executor.select({ id: doctorProfiles.employeeId, name: doctorProfiles.displayName }).from(doctorProfiles).where(inArray(doctorProfiles.employeeId, doctorIds)) : Promise.resolve([]),
    staffNames(rows.flatMap((row) => [row.vitalsBy, row.noteBy, row.signedBy])),
  ]);
  const customerName = new Map(people.map((row) => [row.id, row.name]));
  const numberOf = new Map(numbers.map((row) => [row.id, row.number]));
  const doctorName = new Map(doctors.map((row) => [row.id, row.name]));
  for (const row of displayNames) if (row.name) doctorName.set(row.id, row.name);
  const who = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  return rows.map((row) => ({
    id: row._id,
    customerId: row.customerId,
    customerName: customerName.get(row.customerId) ?? "",
    appointmentId: row.appointmentId ?? null,
    appointmentNumber: row.appointmentId ? (numberOf.get(row.appointmentId) ?? null) : null,
    locationId: row.locationId,
    doctorEmployeeId: row.doctorEmployeeId ?? null,
    doctorName: row.doctorEmployeeId ? (doctorName.get(row.doctorEmployeeId) ?? null) : null,
    status: row.status,
    visitAt: row.visitAt,
    complaint: row.complaint ?? null,
    vitals: { bpSystolic: row.bpSystolic ?? null, bpDiastolic: row.bpDiastolic ?? null, pulse: row.pulse ?? null, temperatureC: row.temperatureC ?? null, weightKg: row.weightKg ?? null, by: who(row.vitalsBy ?? null), at: row.vitalsAt ?? null },
    diagnosis: row.diagnosis ?? null,
    note: row.note ?? null,
    plan: row.plan ?? null,
    followUpOn: row.followUpOn ?? null,
    referral: row.referral ?? null,
    prescription: row.prescription,
    noteBy: who(row.noteBy ?? null),
    noteAt: row.noteAt ?? null,
    signedBy: who(row.signedBy ?? null),
    signedAt: row.signedAt ?? null,
    voidedAt: row.voidedAt ?? null,
    voidReason: row.voidReason ?? null,
    version: row.version,
  }));
}

async function rowOf(actor: ClinicActor, id: string, executor: Executor = getDb()): Promise<EncounterRow> {
  const [row] = await executor.select().from(clinicalEncounters).where(eq(clinicalEncounters._id, assertId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Visit record");
  assertAppointmentBranch(actor, row.locationId);
  return row;
}

/** One visit's record (`clinic.view_records`). */
export async function getEncounter(actor: ClinicActor, id: string): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.viewRecords, "You cannot see patients' records");
  return (await encounterViews([await rowOf(actor, id)]))[0]!;
}

/** The record of an appointment, or null when none was opened (`clinic.view_records`). */
export async function encounterOfAppointment(actor: ClinicActor, appointmentId: string): Promise<EncounterView | null> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.viewRecords, "You cannot see patients' records");
  const [row] = await getDb().select().from(clinicalEncounters).where(and(eq(clinicalEncounters.appointmentId, assertId(appointmentId, "appointmentId")), ne(clinicalEncounters.status, "void"))).limit(1);
  if (!row) return null;
  assertAppointmentBranch(actor, row.locationId);
  return (await encounterViews([row]))[0]!;
}

/** The appointment's doctor: the first of its people with a doctor profile, else its first person. */
async function doctorOfAppointment(executor: Executor, appointmentId: string): Promise<string | null> {
  const people = (
    await executor
      .select({ employeeId: appointmentItems.employeeId })
      .from(appointmentItems)
      .where(and(eq(appointmentItems.appointmentId, appointmentId), sql`${appointmentItems.employeeId} is not null`))
      .orderBy(asc(appointmentItems.position))
  ).flatMap((row) => (row.employeeId ? [row.employeeId] : []));
  if (people.length === 0) return null;
  const doctors = new Set((await executor.select({ id: doctorProfiles.employeeId }).from(doctorProfiles).where(and(inArray(doctorProfiles.employeeId, people), eq(doctorProfiles.isActive, true)))).map((row) => row.id));
  return people.find((id) => doctors.has(id)) ?? people[0]!;
}

export type OpenEncounterInput = { appointmentId: string } | { customerId: string; locationId: string; doctorEmployeeId?: string | null };

/**
 * Opens a visit's record (`clinic.record_vitals` or `clinic.write_notes`). For an appointment: one record, the second call
 * answers the first; a requested, cancelled or no-show appointment has none (409).
 */
export async function openEncounter(actor: ClinicActor, input: OpenEncounterInput, options: { now?: Date } = {}): Promise<{ encounter: EncounterView; created: boolean }> {
  await assertClinicOnPlan();
  requireClinicKey(actor, [CLINIC_KEYS.vitals, CLINIC_KEYS.notes], "You cannot write patients' records");
  const now = options.now ?? new Date();
  const createdBy = await staffIdOrNull(actor.userId);
  if ("appointmentId" in input) {
    const appointmentId = assertId(input.appointmentId, "appointmentId");
    const [appointment] = await getDb().select().from(appointments).where(eq(appointments._id, appointmentId)).limit(1);
    if (!appointment) throw new NotFoundError("Appointment");
    assertAppointmentBranch(actor, appointment.locationId);
    if (!OPENABLE.includes(appointment.status)) throw new ConflictError(`This appointment is ${appointment.status.replace("_", " ")}: it has no visit record`, { status: appointment.status });
    const id = await withTransaction("clinic.encounter.open", async (tx) => {
      const [had] = await tx.select({ id: clinicalEncounters._id }).from(clinicalEncounters).where(and(eq(clinicalEncounters.appointmentId, appointmentId), ne(clinicalEncounters.status, "void"))).limit(1);
      if (had) return { id: had.id, created: false };
      const doctorEmployeeId = await doctorOfAppointment(tx, appointmentId);
      const [made] = await tx
        .insert(clinicalEncounters)
        .values({ customerId: appointment.customerId, appointmentId, locationId: appointment.locationId, doctorEmployeeId, visitAt: appointment.checkedInAt ?? appointment.startsAt, createdBy })
        .onConflictDoNothing()
        .returning({ id: clinicalEncounters._id });
      if (!made) {
        const [raced] = await tx.select({ id: clinicalEncounters._id }).from(clinicalEncounters).where(and(eq(clinicalEncounters.appointmentId, appointmentId), ne(clinicalEncounters.status, "void"))).limit(1);
        return { id: raced!.id, created: false };
      }
      return { id: made.id, created: true };
    });
    return { encounter: (await encounterViews([await rowOf(actor, id.id)]))[0]!, created: id.created };
  }
  const customerId = assertId(input.customerId, "customerId");
  const locationId = assertId(input.locationId, "locationId");
  assertAppointmentBranch(actor, locationId);
  const [customer] = await getDb().select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new ValidationError({ customerId: ["Choose a patient"] });
  let doctorEmployeeId: string | null = null;
  if (input.doctorEmployeeId) {
    doctorEmployeeId = assertId(input.doctorEmployeeId, "doctorEmployeeId");
    const [doctor] = await getDb().select({ id: employees._id }).from(employees).where(eq(employees._id, doctorEmployeeId)).limit(1);
    if (!doctor) throw new ValidationError({ doctorEmployeeId: ["Choose a doctor"] });
  }
  const [made] = await getDb().insert(clinicalEncounters).values({ customerId, locationId, doctorEmployeeId, visitAt: now, createdBy }).returning();
  return { encounter: (await encounterViews([made!]))[0]!, created: true };
}

async function writeRevision(tx: Tx, actor: ClinicActor, encounterId: string, kind: RecordRevisionKind, before: Record<string, unknown> | null, after: Record<string, unknown>, reason: string | null, now: Date): Promise<void> {
  const [last] = await tx.select({ revision: clinicalRecordRevisions.revision }).from(clinicalRecordRevisions).where(eq(clinicalRecordRevisions.encounterId, encounterId)).orderBy(desc(clinicalRecordRevisions.revision)).limit(1);
  await tx.insert(clinicalRecordRevisions).values({ encounterId, revision: (last?.revision ?? 0) + 1, kind, actorUserId: actor.userId, actorName: actor.name.slice(0, 200) || "Staff", reason, before, after, at: now });
}

/**
 * The one write path: locks the record at the version the person read, applies `change`, bumps the version and writes the
 * revision, all in one transaction. 409 when the version moved.
 */
async function changeEncounter(
  actor: ClinicActor,
  id: string,
  version: number,
  kind: RecordRevisionKind,
  reason: string | null,
  change: (row: EncounterRow, tx: Tx) => Promise<{ set: Partial<typeof clinicalEncounters.$inferInsert> }>,
  now: Date,
): Promise<EncounterView> {
  const encounterId = (await rowOf(actor, id))._id;
  await withTransaction(`clinic.encounter.${kind}`, async (tx) => {
    const [row] = await tx.select().from(clinicalEncounters).where(eq(clinicalEncounters._id, encounterId)).for("update").limit(1);
    if (!row) throw new NotFoundError("Visit record");
    if (row.version !== version) throw new ConflictError("This record was changed by someone else. Reload it and try again.", { version: row.version });
    const before = snapshotOf(row);
    const { set } = await change(row, tx);
    const [after] = await tx
      .update(clinicalEncounters)
      .set({ ...set, version: row.version + 1, updatedAt: now })
      .where(and(eq(clinicalEncounters._id, row._id), eq(clinicalEncounters.version, row.version)))
      .returning();
    await writeRevision(tx, actor, row._id, kind, before, snapshotOf(after!), reason, now);
  });
  return (await encounterViews([await rowOf(actor, encounterId)]))[0]!;
}

function vitalsSet(input: VitalsInput, actor: ClinicActor, now: Date): Partial<typeof clinicalEncounters.$inferInsert> {
  const problems: Record<string, string[]> = {};
  const complaint = text(input.complaint, 1000, "complaint", problems);
  Object.assign(problems, vitalsProblems(input));
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return { complaint, bpSystolic: input.bpSystolic ?? null, bpDiastolic: input.bpDiastolic ?? null, pulse: input.pulse ?? null, temperatureC: input.temperatureC ?? null, weightKg: input.weightKg ?? null, vitalsBy: actor.userId, vitalsAt: now };
}

async function noteSet(input: NoteInput, actor: ClinicActor, now: Date): Promise<Partial<typeof clinicalEncounters.$inferInsert>> {
  const problems: Record<string, string[]> = {};
  const diagnosis = text(input.diagnosis, 1000, "diagnosis", problems);
  const note = text(input.note, 4000, "note", problems);
  const plan = text(input.plan, 2000, "plan", problems);
  const referral = text(input.referral, 500, "referral", problems);
  const followUpOn = input.followUpOn ?? null;
  if (followUpOn !== null && (typeof followUpOn !== "string" || !DAY.test(followUpOn) || Number.isNaN(Date.parse(`${followUpOn}T00:00:00Z`)))) problems.followUpOn = ["Not a day (YYYY-MM-DD)"];
  const raw = input.prescription ?? [];
  Object.assign(problems, prescriptionProblems(raw));
  const productIds = [...new Set(raw.flatMap((line) => (line.productId ? [String(line.productId).toLowerCase()] : [])))];
  if (productIds.length > 0) {
    const known = new Set((await getDb().select({ id: products._id }).from(products).where(inArray(products._id, productIds))).map((row) => row.id));
    raw.forEach((line, index) => {
      if (line.productId && !known.has(String(line.productId).toLowerCase())) problems[`prescription.${index}.productId`] = ["Not one of your products"];
    });
  }
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const clean = (value: string | null | undefined) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const prescription = raw.map((line) => ({ medicine: line.medicine.trim(), productId: line.productId ? String(line.productId).toLowerCase() : null, dose: clean(line.dose), frequency: clean(line.frequency), durationDays: line.durationDays ?? null, instructions: clean(line.instructions) }));
  return { diagnosis, note, plan, followUpOn, referral, prescription, noteBy: actor.userId, noteAt: now };
}

function assertOpen(row: EncounterRow): void {
  if (row.status === "signed") throw new ConflictError("This record is signed: amend it with a reason", { status: row.status });
  if (row.status === "void") throw new ConflictError("This record was voided", { status: row.status });
}

/** The complaint and vitals of an open record (`clinic.record_vitals`). */
export async function saveVitals(actor: ClinicActor, id: string, input: VitalsInput & { version: number }, options: { now?: Date } = {}): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.vitals, "You cannot take vitals");
  const now = options.now ?? new Date();
  const set = vitalsSet(input, actor, now);
  return changeEncounter(actor, id, input.version, "vitals", null, async (row) => (assertOpen(row), { set }), now);
}

/** The doctor's part of an open record, the prescription saved whole (`clinic.write_notes`). */
export async function saveNote(actor: ClinicActor, id: string, input: NoteInput & { version: number }, options: { now?: Date } = {}): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.notes, "You cannot write consultation notes");
  const now = options.now ?? new Date();
  const set = await noteSet(input, actor, now);
  const me = await employeeOfUser(actor.userId);
  return changeEncounter(actor, id, input.version, "note", null, async (row) => (assertOpen(row), { set: { ...set, ...(row.doctorEmployeeId ? {} : { doctorEmployeeId: me }) } }), now);
}

/** Signs an open record: it needs a diagnosis or a note (`clinic.write_notes`). */
export async function signEncounter(actor: ClinicActor, id: string, input: { version: number }, options: { now?: Date } = {}): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.notes, "You cannot sign consultation notes");
  const now = options.now ?? new Date();
  const me = await employeeOfUser(actor.userId);
  return changeEncounter(
    actor,
    id,
    input.version,
    "sign",
    null,
    async (row) => {
      assertOpen(row);
      if (!row.diagnosis && !row.note) throw new ValidationError({ diagnosis: ["Write the diagnosis or a note before signing"] });
      return { set: { status: "signed", signedBy: actor.userId, signedAt: now, ...(row.doctorEmployeeId ? {} : { doctorEmployeeId: me }) } };
    },
    now,
  );
}

const reasonOf = (value: string | null | undefined): string => {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  if (reason.length > 200) throw new ValidationError({ reason: ["At most 200 characters"] });
  return reason;
};

/** Amends a signed record with a reason: the vitals, the note or both, as given (`clinic.write_notes`). */
export async function amendEncounter(actor: ClinicActor, id: string, input: { version: number; reason: string; vitals?: VitalsInput; note?: NoteInput }, options: { now?: Date } = {}): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.notes, "You cannot amend consultation notes");
  const now = options.now ?? new Date();
  const reason = reasonOf(input.reason);
  if (!input.vitals && !input.note) throw new ValidationError({ note: ["Give what changes"] });
  const vitals = input.vitals ? vitalsSet(input.vitals, actor, now) : {};
  const note = input.note ? await noteSet(input.note, actor, now) : null;
  return changeEncounter(
    actor,
    id,
    input.version,
    "amend",
    reason,
    async (row) => {
      if (row.status !== "signed") throw new ConflictError(row.status === "open" ? "This record is not signed yet: save it instead" : "This record was voided", { status: row.status });
      return { set: { ...vitals, ...(note ?? {}) } };
    },
    now,
  );
}

/** Voids a record written in error, with a reason (`clinic.write_notes`). The appointment may then have a new one. */
export async function voidEncounter(actor: ClinicActor, id: string, input: { version: number; reason: string }, options: { now?: Date } = {}): Promise<EncounterView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.notes, "You cannot void consultation notes");
  const now = options.now ?? new Date();
  const reason = reasonOf(input.reason);
  return changeEncounter(
    actor,
    id,
    input.version,
    "void",
    reason,
    async (row) => {
      if (row.status === "void") throw new ConflictError("This record was voided already", { status: row.status });
      return { set: { status: "void", voidedBy: actor.userId, voidedAt: now, voidReason: reason } };
    },
    now,
  );
}

/** The record's edit history, oldest first (`clinic.view_records`). */
export async function encounterRevisions(actor: ClinicActor, id: string): Promise<RevisionView[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.viewRecords, "You cannot see patients' records");
  const row = await rowOf(actor, id);
  const rows = await getDb().select().from(clinicalRecordRevisions).where(eq(clinicalRecordRevisions.encounterId, row._id)).orderBy(asc(clinicalRecordRevisions.revision));
  return rows.map((revision) => ({ revision: revision.revision, kind: revision.kind, actorName: revision.actorName, reason: revision.reason ?? null, at: revision.at, changes: changedFields(revision.before ?? null, revision.after) }));
}
