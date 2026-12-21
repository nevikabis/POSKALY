/**
 * CLN-C (D-943): a clinic's patient card on the customer, kept in `customers.profile` beside the salon card's keys
 * (customers/salon-profile.ts writes both): the day of birth, sex, blood group, long-term conditions and an emergency
 * contact. Allergies are the salon card's `allergies`: one list of what the person reacts to, whatever the business.
 *
 * Pure: the browser reads the same rules (the form's checks, the age on the visit page and the prescription). Clinical
 * data: never written to the Activity log (D-756), cleared by erasure with the rest of the profile.
 */

export const PATIENT_SEXES = ["female", "male", "other"] as const;
export type PatientSex = (typeof PATIENT_SEXES)[number];

export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/** The longest text each patient key takes (the body schema refuses longer). */
export const PATIENT_PROFILE_MAX = { conditions: 500, emergencyName: 120, emergencyPhone: 40 } as const;

/** The oldest year of birth taken (a typo, not a patient, before it). */
export const FIRST_BIRTH_YEAR = 1900;

const FULL_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_ONLY = /^(\d{4})$/;

/**
 * Why a day of birth cannot be kept, or null when it can: `YYYY-MM-DD` (a real day) or `YYYY` alone, from 1900 and not after
 * `today` (`YYYY-MM-DD`, the business's day).
 */
export function dateOfBirthProblem(value: string, today: string): string | null {
  const full = FULL_DAY.exec(value);
  const year = full ? Number(full[1]) : YEAR_ONLY.test(value) ? Number(value) : null;
  if (year === null) return "Enter the day of birth (YYYY-MM-DD) or the year";
  if (full) {
    const month = Number(full[2]);
    const day = Number(full[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "Not a day";
  }
  if (year < FIRST_BIRTH_YEAR) return `The year of birth is ${FIRST_BIRTH_YEAR} or later`;
  if (value > today.slice(0, value.length)) return "The day of birth cannot be after today";
  return null;
}

/** A patient's age on `onDay`: whole years, and months under two years (a baby's dose is by months). */
export interface PatientAge {
  years: number;
  /** Whole months, under two years only (a full day of birth); null otherwise. */
  months: number | null;
  /** From the year alone: the person may not have had this year's birthday yet. */
  approximate: boolean;
}

/** The age on `onDay` (`YYYY-MM-DD`) of someone born on `dateOfBirth` (`YYYY-MM-DD` or `YYYY`); null when not told or not a day. Pure. */
export function patientAge(dateOfBirth: string | null | undefined, onDay: string): PatientAge | null {
  if (!dateOfBirth) return null;
  const on = FULL_DAY.exec(onDay);
  if (!on) return null;
  const [onYear, onMonth, onDate] = [Number(on[1]), Number(on[2]), Number(on[3])];
  if (YEAR_ONLY.test(dateOfBirth)) {
    const years = onYear - Number(dateOfBirth);
    return years >= 0 ? { years, months: null, approximate: true } : null;
  }
  const born = FULL_DAY.exec(dateOfBirth);
  if (!born) return null;
  const [year, month, date] = [Number(born[1]), Number(born[2]), Number(born[3])];
  let months = (onYear - year) * 12 + (onMonth - month);
  if (onDate < date) months -= 1;
  if (months < 0) return null;
  const years = Math.floor(months / 12);
  return { years, months: years < 2 ? months : null, approximate: false };
}

/** The year of birth for someone `age` years old on `today` (`YYYY-MM-DD`), as the form keeps an age typed in place of the day. */
export function birthYearForAge(age: number, today: string): string | null {
  if (!Number.isInteger(age) || age < 0 || age > 130) return null;
  const year = Number(today.slice(0, 4)) - age;
  return year >= FIRST_BIRTH_YEAR ? String(year) : null;
}
