import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { users as staff } from "@/lib/pg/schema";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError } from "@/lib/api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { featureRefusal } from "@/lib/port-shims/entitlements";
import { APPOINTMENTS_MODULE, assertAppointmentsOnPlan, type AppointmentActor } from "@/lib/appointments/appointment-actor";

/**
 * BT T3 Clinic (D-756): who may do what with a clinic's clinical record, lab and doctors' settlement, and the feature that
 * carries them.
 *
 *   clinic.view_records   a patient's visits, prescriptions, lab results, the timeline and the record's edit history
 *   clinic.record_vitals  the complaint and vitals of an open visit (the nurse; the doctor too)
 *   clinic.write_notes    the diagnosis, note, plan, follow-up, referral and prescription; sign, amend, void (the doctor)
 *   clinic.order_tests    order tests, cancel one not yet billed, bring the unbilled ones to the till (doctor and desk)
 *   clinic.lab_results    the lab's work list: collect, result, release (the lab; it sees the tests, not the notes)
 *   clinic.settlements    doctors' monthly statements: close a month, mark it paid, void a closing (the manager)
 *
 * The plan feature `clinic.records` is type-only (F1, D-751): on for a clinic's shop and no other, whatever the plan says;
 * the appointments feature carries it (the record hangs off the appointment). Both refuse as the API's gate does
 * (403 MODULE_DISABLED).
 */

export const CLINIC_FEATURE = "clinic.records";

export const CLINIC_KEYS = {
  viewRecords: "clinic.view_records",
  vitals: "clinic.record_vitals",
  notes: "clinic.write_notes",
  orderTests: "clinic.order_tests",
  labResults: "clinic.lab_results",
  settlements: "clinic.settlements",
} as const;
export type ClinicKey = (typeof CLINIC_KEYS)[keyof typeof CLINIC_KEYS];

export type ClinicActor = AppointmentActor;

export async function assertClinicOnPlan(): Promise<void> {
  await assertAppointmentsOnPlan();
  if (!(await tenantHasFeature(CLINIC_FEATURE))) throw featureRefusal(CLINIC_FEATURE, APPOINTMENTS_MODULE);
}

export function mayClinic(actor: Pick<ClinicActor, "permissions">, key: ClinicKey): boolean {
  return hasPermission(actor.permissions, key);
}

/** 403 naming the keys, any one of which would do. */
export function requireClinicKey(actor: Pick<ClinicActor, "permissions">, keys: ClinicKey | readonly ClinicKey[], words: string): void {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.some((key) => hasPermission(actor.permissions, key))) return;
  const refusal = new AuthorizationError(words);
  refusal.details = { permissions: [...list] };
  throw refusal;
}

/** Staff names by login id (who took vitals, signed, resulted). */
export async function staffNames(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, unique));
  return new Map(rows.map((row) => [row.id, row.name]));
}
