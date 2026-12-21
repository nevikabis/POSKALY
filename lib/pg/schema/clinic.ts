import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, jsonb, smallint, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, money, rate, table, timestamps } from "../columns";
import { products } from "./catalog";
import { employees } from "./hr";

/**
 * BT T2 Clinic (D-755; docs/business-types/06-clinic.md): a doctor's profile, one per employee.
 *
 * - Who they are: specialty, degrees, the registration number (BMDC in Bangladesh), all free text the owner types.
 * - Where and when they sit (`chambers`): weekly hours by branch, `{ locationId, weekday 0 (Sunday) to 6, from, to }` on the
 *   branch's clock (`HH:MM`). The slot engine (appointments/slots.ts) takes them as working time beside published shifts,
 *   so a doctor is bookable without an HR roster.
 * - What a consultation costs (`consultation_product_id` and the fees): a booking of that service with this doctor is
 *   priced by the clinic's rule (clinic/consultation-fee.ts): the new-patient fee, the follow-up fee within
 *   `follow_up_days` of the patient's last full-fee visit with this doctor, the report fee for a report-only visit within
 *   `report_days`. The fee and its kind are written on the appointment item at booking, so the bill takes what was quoted.
 * - `own_serial`: the doctor has a serial queue of their own at each chamber branch (a queue service and counter named
 *   after them, `queue_services.employee_id`); a checked-in patient takes its next token.
 *
 * A profile is switched off (`is_active`), never deleted.
 */

/** BT T2 Clinic (D-755): how a consultation was priced, kept on its appointment item. */
export const VISIT_KINDS = ["new", "follow_up", "report"] as const;
export type VisitKind = (typeof VISIT_KINDS)[number];

/** One weekly sitting: a branch, a weekday (0 Sunday … 6 Saturday) and its hours on the branch's clock. */
export interface ChamberHoursJson {
  locationId: string;
  weekday: number;
  from: string;
  to: string;
}

export const doctorProfiles = table(
  "doctor_profiles",
  {
    _id: idPk(),
    employeeId: idRef().notNull(),
    /** The name patients see ("Dr Rahman"); the employee's name when empty. */
    displayName: varchar({ length: 80 }),
    specialty: varchar({ length: 80 }),
    degrees: varchar({ length: 200 }),
    /** The medical council's registration (BMDC A-12345). */
    registrationNo: varchar({ length: 40 }),
    chambers: jsonb().$type<ChamberHoursJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** The service its fees price; none: the service's own price stands. */
    consultationProductId: idRef(),
    newFee: money(),
    followUpFee: money(),
    followUpDays: smallint(),
    reportFee: money(),
    reportDays: smallint(),
    ownSerial: boolean().notNull().default(false),
    /**
     * BT T3 (D-756): the doctor's share in percent of what their consultations bill (net of the sale's discount, before tax)
     * and of the tests they order; null: none. The month's settlement (doctor_settlements) applies them.
     */
    consultationSharePct: rate(),
    labSharePct: rate(),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("doctor_profiles_employee_key").on(t.employeeId),
    index("doctor_profiles_consultation_product_idx").on(t.consultationProductId).where(sql`${t.consultationProductId} is not null`),
    check("doctor_profiles_fees_check", sql`coalesce(${t.newFee}, 0) >= 0 and coalesce(${t.followUpFee}, 0) >= 0 and coalesce(${t.reportFee}, 0) >= 0`),
    check(
      "doctor_profiles_windows_check",
      sql`(${t.followUpFee} is null) = (${t.followUpDays} is null) and (${t.reportFee} is null) = (${t.reportDays} is null) and coalesce(${t.followUpDays}, 1) between 1 and 90 and coalesce(${t.reportDays}, 1) between 1 and 90`,
    ),
    check("doctor_profiles_share_check", sql`coalesce(${t.consultationSharePct}, 0) between 0 and 100 and coalesce(${t.labSharePct}, 0) between 0 and 100`),
    check("doctor_profiles_fee_needs_service_check", sql`${t.newFee} is null or ${t.consultationProductId} is not null`),
    foreignKey({ name: "doctor_profiles_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "doctor_profiles_consultation_product_id_fkey", columns: [t.consultationProductId], foreignColumns: [products._id] }),
  ],
);
