import type { HrAppliesTo, VariablePayBasis } from "@/lib/hr/hr-values";

/**
 * Variable pay (docs/HRM2_PLAN.md §4.6, E3, Q16), pure: from someone's types,
 * days, shifts and pending entries, the payslip lines of a regular pay run,
 * one per type ("Tiffin 24 × 60 = 1,440").
 *
 *   per_day_present  the days they worked (paid minutes on the day) × the rate
 *   per_shift_label  their published shifts with the type's label, on days they
 *                    worked, × the rate ("Night")
 *   per_hour         the hours they worked × the rate
 *   manual           the entries given by hand or by CSV and not yet paid,
 *                    added up (`pending` → the run that pays them → `applied`)
 *
 * The first three are worked out by the run for the types switched on that
 * apply to the person; manual entries are paid whatever the type's state now,
 * since they were given to that person. A deduction type takes its amount
 * off (a canteen bill); an earning adds to gross. Client-safe.
 */

export const VARIABLE_PAY_LIMITS = { name: 80, shiftLabel: 60, note: 500, rate: 1_000_000_000, quantity: 100_000, amount: 1_000_000_000, csvRows: 2000, gridCells: 2000 } as const;

export interface VariablePayTypeFacts {
  id: string;
  name: string;
  section: "earning" | "deduction";
  basis: VariablePayBasis;
  rate: number | null;
  shiftLabel: string | null;
  accountId: string | null;
  appliesTo: HrAppliesTo;
  active: boolean;
}

/** Who a type is matched against: the person, their department, job title and the roles of their login. */
export interface VariablePayPerson {
  id: string;
  departmentId: string | null;
  jobTitle: string | null;
  roleIds: readonly string[];
}

export interface VariablePayEntryFacts {
  id: string;
  typeId: string;
  day: string;
  quantity: number | null;
  amount: number;
}

export interface VariablePayFacts {
  /** Days with paid minutes, in the days they were employed in the period. */
  workedDays: ReadonlyArray<{ day: string; workedMinutes: number }>;
  /** Their published shifts with a label, in the period. */
  labelledShifts: ReadonlyArray<{ day: string; label: string }>;
  /** Their pending entries, for days up to the period's end. */
  entries: readonly VariablePayEntryFacts[];
}

export interface VariablePayLine {
  typeId: string;
  section: "earning" | "deduction";
  name: string;
  quantity: number | null;
  rate: number | null;
  amount: number;
  accountId: string | null;
  /** The entries a manual type's line pays. */
  entryIds: string[];
}

const sameText = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Whether a type (a bonus template, a cycle) applies to someone: everyone, or one of the listed departments, job titles, roles or people. */
export function appliesToPerson(appliesTo: HrAppliesTo | null | undefined, person: VariablePayPerson): boolean {
  if (!appliesTo || appliesTo.everyone) return true;
  if (appliesTo.employeeIds?.includes(person.id)) return true;
  if (person.departmentId && appliesTo.departmentIds?.includes(person.departmentId)) return true;
  if (person.jobTitle && appliesTo.jobTitles?.some((title) => sameText(title, person.jobTitle))) return true;
  return person.roleIds.some((roleId) => appliesTo.roleIds?.includes(roleId));
}

/** The money an entry of a type is worth: as given, or its quantity × the type's rate. Null when neither is there. */
export function entryAmount(type: Pick<VariablePayTypeFacts, "rate">, input: { quantity?: number | null; amount?: number | null }): number | null {
  if (input.amount !== null && input.amount !== undefined) return input.amount;
  if (input.quantity !== null && input.quantity !== undefined && type.rate !== null) return input.quantity * type.rate;
  return null;
}

const hoursOf = (minutes: number) => Math.round((minutes / 60) * 10_000) / 10_000;

/** Someone's variable pay lines for a regular run, in the types' order (see the file comment). */
export function variablePayLines(types: readonly VariablePayTypeFacts[], person: VariablePayPerson, facts: VariablePayFacts): VariablePayLine[] {
  const lines: VariablePayLine[] = [];
  const worked = facts.workedDays.filter((day) => day.workedMinutes > 0);
  const workedOn = new Set(worked.map((day) => day.day));
  for (const type of types) {
    const base = { typeId: type.id, section: type.section, name: type.name, accountId: type.accountId, entryIds: [] as string[] };
    if (type.basis === "manual") {
      const own = facts.entries.filter((entry) => entry.typeId === type.id);
      if (own.length === 0) continue;
      const quantities = own.map((entry) => entry.quantity);
      const counted = quantities.every((quantity) => quantity !== null);
      const quantity = counted ? Math.round(quantities.reduce<number>((total, value) => total + (value ?? 0), 0) * 10_000) / 10_000 : null;
      const amount = own.reduce((total, entry) => total + entry.amount, 0);
      const byRate = counted && type.rate !== null && own.every((entry) => Math.abs(entry.amount - (entry.quantity ?? 0) * type.rate!) < 0.005);
      lines.push({ ...base, quantity, rate: byRate ? type.rate : null, amount, entryIds: own.map((entry) => entry.id) });
      continue;
    }
    if (!type.active || type.rate === null || type.rate <= 0 || !appliesToPerson(type.appliesTo, person)) continue;
    if (type.basis === "per_day_present") {
      if (worked.length) lines.push({ ...base, quantity: worked.length, rate: type.rate, amount: worked.length * type.rate });
    } else if (type.basis === "per_shift_label") {
      const count = facts.labelledShifts.filter((shift) => sameText(shift.label, type.shiftLabel) && workedOn.has(shift.day)).length;
      if (count) lines.push({ ...base, quantity: count, rate: type.rate, amount: count * type.rate });
    } else {
      const minutes = worked.reduce((total, day) => total + day.workedMinutes, 0);
      if (minutes) lines.push({ ...base, quantity: hoursOf(minutes), rate: type.rate, amount: (minutes / 60) * type.rate });
    }
  }
  return lines;
}
