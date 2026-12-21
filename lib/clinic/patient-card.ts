import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, locations } from "@/lib/pg/schema";
import { NotFoundError } from "@/lib/api/errors";
import { PATIENT_SEXES, type PatientSex } from "@/lib/customers/patient-profile";
import { assertId } from "@/lib/appointments/appointment-actor";
import { assertClinicOnPlan, CLINIC_KEYS, requireClinicKey, type ClinicActor } from "./clinic-access";
import { readDoctorProfile } from "./doctor-profiles";
import { getEncounter } from "./encounters";
import { listLabOrders } from "./lab-orders";

/**
 * CLN-C (D-943): what a doctor, a nurse, the lab and the desk must see of a patient before they touch them, wherever they
 * work (the visit's header, the appointment drawer, the medical record, the printed prescription): the allergies and
 * long-term conditions as a warning, the age (from the day of birth) and sex, the blood group and an emergency contact.
 * Read from the customer's profile (customers/patient-profile.ts); never written to the Activity log (D-756).
 *
 * And the printed prescription's header: the branch's address and phone, the doctor's degrees, specialty and registration
 * (BMDC), and the tests ordered at the visit.
 */

export interface PatientCard {
  id: string;
  name: string;
  phone: string | null;
  /** `YYYY-MM-DD`, or `YYYY` when only the age was told; the age is worked out where it is shown (patientAge). */
  dateOfBirth: string | null;
  sex: PatientSex | null;
  bloodGroup: string | null;
  allergies: string | null;
  conditions: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
}

/** Whoever works with the patient in the clinic: the record's readers, the nurse, the doctor, the desk that orders tests, the lab. */
const CARD_READERS = [CLINIC_KEYS.viewRecords, CLINIC_KEYS.vitals, CLINIC_KEYS.notes, CLINIC_KEYS.orderTests, CLINIC_KEYS.labResults] as const;

async function cardOf(customerId: string): Promise<PatientCard> {
  const [row] = await getDb().select({ id: customers._id, name: customers.name, phone: customers.phone, profile: customers.profile }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!row) throw new NotFoundError("Patient");
  const profile = row.profile ?? {};
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? null,
    dateOfBirth: profile.dateOfBirth ?? null,
    sex: (PATIENT_SEXES as readonly string[]).includes(profile.sex ?? "") ? (profile.sex as PatientSex) : null,
    bloodGroup: profile.bloodGroup ?? null,
    allergies: profile.allergies ?? null,
    conditions: profile.conditions ?? null,
    emergencyName: profile.emergencyName ?? null,
    emergencyPhone: profile.emergencyPhone ?? null,
  };
}

/** A patient's card (any clinic key but the settlements'). A customer is one list for every branch, so no branch is checked. */
export async function patientCard(actor: ClinicActor, customerIdInput: string): Promise<PatientCard> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CARD_READERS, "You cannot see patients");
  return cardOf(assertId(customerIdInput, "customerId"));
}

export interface PrescriptionSheet {
  /** The visit's branch: its name, address and phone, printed under the clinic's name. */
  branch: { name: string; address: string | null; phone: string | null };
  /** The visit's doctor as their profile says (null: no doctor, or no profile: the visit's doctor name alone prints). */
  doctor: { name: string; specialty: string | null; degrees: string | null; registrationNo: string | null } | null;
  patient: PatientCard;
  /** The tests ordered at this visit, not cancelled, in the order they were ordered. */
  tests: string[];
}

/** What the printed prescription needs beside the visit itself (`clinic.view_records`, the visit's branch). */
export async function prescriptionSheet(actor: ClinicActor, visitId: string): Promise<PrescriptionSheet> {
  const visit = await getEncounter(actor, visitId);
  const [branch] = await getDb().select({ name: locations.name, address: locations.address, phone: locations.phone }).from(locations).where(eq(locations._id, visit.locationId)).limit(1);
  const profile = visit.doctorEmployeeId ? await readDoctorProfile(visit.doctorEmployeeId) : null;
  const orders = await listLabOrders(actor, { encounterId: visit.id, state: "all" });
  const tests = [...orders]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .flatMap((order) => order.tests.filter((test) => test.status !== "cancelled").map((test) => test.name));
  return {
    branch: { name: branch?.name ?? "", address: branch?.address?.trim() || null, phone: branch?.phone?.trim() || null },
    doctor: profile ? { name: profile.displayName, specialty: profile.specialty, degrees: profile.degrees, registrationNo: profile.registrationNo } : null,
    patient: await cardOf(visit.customerId),
    tests,
  };
}
