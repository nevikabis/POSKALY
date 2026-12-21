import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { employees, type CustomerProfileColumn } from "@/lib/pg/schema";
import { ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import type { CustomerProfile, CustomerProfileView } from "./customer-types";
import { PATIENT_PROFILE_MAX } from "./patient-profile";

/**
 * The salon client card on a customer (`customers.profile`): allergies, hair type, skin type, the stylist
 * they ask for and service notes (a formula, what they liked). Every key is optional; a card with nothing left on it is
 * stored as null. The edit form of a business with appointments shows it ("Salon details"); the customer's answer carries
 * it with the preferred stylist's name, and the page's header shows "Allergy" while allergies are written.
 *
 * Clinic port C (posmic CLN-C, D-943): a clinic keeps its patient card in the same profile (./patient-profile.ts): the day of
 * birth, sex, blood group, long-term conditions and an emergency contact; its form shows "Patient details" in place of the
 * salon card.
 */

export const CUSTOMER_PROFILE_KEYS = [
  "allergies",
  "hairType",
  "skinType",
  "preferredStaffId",
  "serviceNotes",
  // Clinic port C: a clinic's patient card (./patient-profile.ts), in the same profile.
  "dateOfBirth",
  "sex",
  "bloodGroup",
  "conditions",
  "emergencyName",
  "emergencyPhone",
] as const;

/** The longest text each key takes (the body schema refuses longer). */
export const CUSTOMER_PROFILE_MAX = { allergies: 500, hairType: 80, skinType: 80, serviceNotes: 2000, ...PATIENT_PROFILE_MAX } as const;

/** A save's profile: a key absent keeps it, null or blank clears it; the whole profile null clears the card. */
export type CustomerProfilePatch = { [K in keyof CustomerProfile]?: string | null | undefined };

/** The card after a save (`current` merged with `patch`): text trimmed, blanks dropped, nothing left → null. */
export function mergeCustomerProfile(current: CustomerProfileColumn | null | undefined, patch: CustomerProfilePatch | null): CustomerProfileColumn | null {
  if (patch === null) return null;
  const next: CustomerProfileColumn = {};
  for (const key of CUSTOMER_PROFILE_KEYS) {
    const raw = patch[key] !== undefined ? patch[key] : current?.[key];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value) next[key] = key === "preferredStaffId" ? value.toLowerCase() : value;
  }
  return Object.keys(next).length > 0 ? next : null;
}

/** The preferred stylist must be one of the business's employees. */
export async function assertPreferredStaff(employeeId: string | null | undefined): Promise<void> {
  if (!employeeId) return;
  if (!isValidId(employeeId)) throw new ValidationError({ "profile.preferredStaffId": ["Not a valid id"] });
  const [found] = await getDb().select({ id: employees._id }).from(employees).where(eq(employees._id, employeeId.toLowerCase())).limit(1);
  if (!found) throw new ValidationError({ "profile.preferredStaffId": ["That staff member does not exist"] });
}

/** The card as the customer's answer carries it: every key (null: not said) and the preferred stylist's name. */
export async function customerProfileView(profile: CustomerProfileColumn | null | undefined): Promise<CustomerProfileView | null> {
  if (!profile) return null;
  const staffId = profile.preferredStaffId ?? null;
  const [person] = staffId ? await getDb().select({ name: employees.name }).from(employees).where(eq(employees._id, staffId)).limit(1) : [];
  return {
    allergies: profile.allergies ?? null,
    hairType: profile.hairType ?? null,
    skinType: profile.skinType ?? null,
    preferredStaffId: staffId,
    preferredStaffName: person?.name ?? null,
    serviceNotes: profile.serviceNotes ?? null,
    dateOfBirth: profile.dateOfBirth ?? null,
    sex: profile.sex ?? null,
    bloodGroup: profile.bloodGroup ?? null,
    conditions: profile.conditions ?? null,
    emergencyName: profile.emergencyName ?? null,
    emergencyPhone: profile.emergencyPhone ?? null,
  };
}
