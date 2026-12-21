/**
 * BT T1 Pharmacy (D-757; docs/business-types/01-pharmacy.md): the words of a medicine's profile, shared by the schema's
 * CHECKs, core's rules and (copied, held equal by core's test) the contracts.
 *
 * - A dosage form is how the medicine is taken or applied: what the pharmacist reads beside the brand.
 * - A strength unit is what an ingredient's amount is in ("500 mg", "125 mg/5 ml", "1 %").
 */

export const DOSAGE_FORMS = [
  "tablet",
  "capsule",
  "syrup",
  "suspension",
  "solution",
  "drops",
  "injection",
  "infusion",
  "inhaler",
  "nasal_spray",
  "cream",
  "ointment",
  "gel",
  "lotion",
  "powder",
  "sachet",
  "suppository",
  "patch",
  "other",
] as const;
export type DosageForm = (typeof DOSAGE_FORMS)[number];

export const STRENGTH_UNITS = ["mg", "g", "mcg", "ml", "mg/ml", "mg/5ml", "iu", "%", "mmol"] as const;
export type StrengthUnit = (typeof STRENGTH_UNITS)[number];

export const MEDICINE_GENERIC_STATUSES = ["active", "archived"] as const;
export type MedicineGenericStatus = (typeof MEDICINE_GENERIC_STATUSES)[number];

/** A combination medicine holds at most this many ingredients (a cough syrup has four or five). */
export const MAX_MEDICINE_INGREDIENTS = 8;

/** A generic's name as it is matched: trimmed, single spaces, lower case ("Paracetamol " and "paracetamol" are one). */
export function genericNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * BT T3 Pharmacy (D-759): where a medicine is kept. `room` is the shelf; `refrigerated` is the fridge at 2–8 °C and
 * `frozen` the freezer at −15 °C or colder, the cold chain: marked when it is received and listed on the branch's fridge
 * list. Null: not said (kept as a shelf item).
 */
export const STORAGE_CONDITIONS = ["room", "refrigerated", "frozen"] as const;
export type StorageCondition = (typeof STORAGE_CONDITIONS)[number];
export const COLD_STORAGE = ["refrigerated", "frozen"] as const satisfies readonly StorageCondition[];
export type ColdStorage = (typeof COLD_STORAGE)[number];
