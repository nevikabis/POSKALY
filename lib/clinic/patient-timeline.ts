import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, appointments, clinicalEncounters, clinicalRecordRevisions, customers, sales } from "@/lib/pg/schema";
import { NotFoundError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { assertId } from "@/lib/appointments/appointment-actor";
import { assertClinicOnPlan, CLINIC_KEYS, requireClinicKey, type ClinicActor } from "./clinic-access";
import { encounterViews, type EncounterView } from "./encounters";
import { listLabOrders, type LabOrderView } from "./lab-orders";

/**
 * BT T3 Clinic (D-756): a patient's medical record on one page, newest first (`clinic.view_records`).
 *
 * The entries: each visit's record (vitals, diagnosis, note, prescription; how many times it was changed and when last),
 * each lab order with its results and report PDFs, each appointment that has no record (booked, missed, cancelled), and each
 * bill (a sale to the patient: its number, total and state). A voided record shows as voided, with its reason. Only the
 * branches the person works at (a record of another branch is left out, not named).
 */

export type TimelineEntry =
  | { kind: "visit"; at: Date; visit: EncounterView; revisions: number; lastChangedAt: Date | null }
  | { kind: "lab"; at: Date; order: LabOrderView }
  | { kind: "appointment"; at: Date; appointment: { id: string; number: string; status: string; services: string[]; locationId: string } }
  | { kind: "bill"; at: Date; bill: { saleId: string; number: string; total: number; status: string; locationId: string } };

export interface PatientTimeline {
  patient: { id: string; name: string; phone: string | null };
  entries: TimelineEntry[];
}

const LIMIT = 200;

export async function patientTimeline(actor: ClinicActor, customerIdInput: string): Promise<PatientTimeline> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.viewRecords, "You cannot see patients' records");
  const customerId = assertId(customerIdInput, "customerId");
  const db = getDb();
  const [patient] = await db.select({ id: customers._id, name: customers.name, phone: customers.phone }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!patient) throw new NotFoundError("Patient");
  const visible = (locationId: string) => canAccessLocation(actor.scope, locationId);

  const visitRows = (await db.select().from(clinicalEncounters).where(eq(clinicalEncounters.customerId, customerId)).orderBy(desc(clinicalEncounters.visitAt)).limit(LIMIT)).filter((row) => visible(row.locationId));
  const visits = await encounterViews(visitRows);
  const revisions = visitRows.length
    ? await db.select({ encounterId: clinicalRecordRevisions.encounterId, at: clinicalRecordRevisions.at }).from(clinicalRecordRevisions).where(inArray(clinicalRecordRevisions.encounterId, visitRows.map((row) => row._id)))
    : [];
  const orders = await listLabOrders(actor, { customerId, state: "all", limit: LIMIT });
  const withVisit = visitRows.flatMap((row) => (row.appointmentId && row.status !== "void" ? [row.appointmentId] : []));
  const bookings = (
    await db
      .select()
      .from(appointments)
      .where(and(eq(appointments.customerId, customerId), withVisit.length ? notInArray(appointments._id, withVisit) : undefined))
      .orderBy(desc(appointments.startsAt))
      .limit(LIMIT)
  ).filter((row) => visible(row.locationId));
  const services = bookings.length ? await db.select({ appointmentId: appointmentItems.appointmentId, name: appointmentItems.name }).from(appointmentItems).where(inArray(appointmentItems.appointmentId, bookings.map((row) => row._id))) : [];
  const bills = (await db.select({ id: sales._id, number: sales.number, total: sales.total, status: sales.status, soldAt: sales.soldAt, locationId: sales.locationId }).from(sales).where(eq(sales.customerId, customerId)).orderBy(desc(sales.soldAt)).limit(LIMIT)).filter((row) => visible(row.locationId));

  const entries: TimelineEntry[] = [
    ...visits.map((visit): TimelineEntry => {
      const mine = revisions.filter((revision) => revision.encounterId === visit.id);
      const last = mine.reduce<Date | null>((latest, revision) => (!latest || revision.at > latest ? revision.at : latest), null);
      return { kind: "visit", at: visit.visitAt, visit, revisions: mine.length, lastChangedAt: last };
    }),
    ...orders.map((order): TimelineEntry => ({ kind: "lab", at: order.createdAt, order })),
    ...bookings.map((row): TimelineEntry => ({ kind: "appointment", at: row.startsAt, appointment: { id: row._id, number: row.number, status: row.status, services: services.filter((item) => item.appointmentId === row._id).map((item) => item.name), locationId: row.locationId } })),
    ...bills.map((row): TimelineEntry => ({ kind: "bill", at: row.soldAt, bill: { saleId: row.id, number: row.number, total: row.total, status: row.status, locationId: row.locationId } })),
  ];
  entries.sort((a, b) => b.at.getTime() - a.at.getTime());
  return { patient: { id: patient.id, name: patient.name, phone: patient.phone ?? null }, entries };
}

/** The doctor's own open visits today and those waiting for a signature, for the clinic's work list. */
export async function openVisits(actor: ClinicActor, query: { locationId?: string | null; doctorEmployeeId?: string | null } = {}): Promise<EncounterView[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.viewRecords, "You cannot see patients' records");
  const where = [eq(clinicalEncounters.status, "open" as const)];
  if (query.locationId) where.push(eq(clinicalEncounters.locationId, assertId(query.locationId, "locationId")));
  if (query.doctorEmployeeId) where.push(eq(clinicalEncounters.doctorEmployeeId, assertId(query.doctorEmployeeId, "doctorEmployeeId")));
  const rows = (await getDb().select().from(clinicalEncounters).where(and(...where)).orderBy(desc(clinicalEncounters.visitAt)).limit(LIMIT)).filter((row) => canAccessLocation(actor.scope, row.locationId));
  return encounterViews(rows);
}
