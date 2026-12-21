import { and, asc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { variablePayLines, type VariablePayEntryFacts, type VariablePayPerson, type VariablePayTypeFacts } from "@/lib/hr/variable-pay-rules";
import { employees, hrShifts, hrVariablePayEntries, hrVariablePayTypes, userExtraRoles, users } from "@/lib/pg/schema";
import { NO_PAY_STEP_LINES, nothingLoaded, type PayStepApply, type PayStepLoad } from "./types";

/**
 * Variable allowances (docs/HRM2_PLAN.md §4.6, E3, Q16): a pay step.
 * `calculatePay` runs it after the regular lines, the one-offs and the
 * draft's own lines, before percent-of-gross lines, so an allowance is part of
 * gross like a one-off.
 *
 * Off (Settings → HR → Variable pay) or on a bonus run it adds nothing. On, it
 * reads the types, the person's labelled published shifts and their pending
 * entries (lib/hr/variable-pay.ts), and adds one `variable` line per type,
 * named after the type (lib/hr/variable-pay-rules.ts). Approving the run marks
 * the entries a line paid `applied` with that line; voiding it puts them back
 * to `pending` (lib/hr/variable-pay.ts, called from lib/hr/pay-runs.ts).
 */

/** One person's share of what `load` reads. */
export interface VariableStepData {
  person: VariablePayPerson;
  /** Every type, in order; the same list for everyone on the run. */
  types: readonly VariablePayTypeFacts[];
  shifts: Array<{ day: string; label: string }>;
  entries: VariablePayEntryFacts[];
}

/** The types as the rules read them, in their order. */
export function variableTypeFacts(rows: ReadonlyArray<typeof hrVariablePayTypes.$inferSelect>): VariablePayTypeFacts[] {
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    section: row.section === "deduction" ? "deduction" : "earning",
    basis: row.basis,
    rate: row.rate ?? null,
    shiftLabel: row.shiftLabel ?? null,
    accountId: row.accountId ?? null,
    appliesTo: row.appliesTo,
    active: row.isActive,
  }));
}

/** Reads, once per pay run, what the step needs for everyone on it. */
export const load: PayStepLoad<VariableStepData> = async (ctx) => {
  if (!hrFeatureOn(ctx.hr, "variablePay") || ctx.run.kind !== "regular" || ctx.employeeIds.length === 0) return nothingLoaded<VariableStepData>();
  const ids = [...ctx.employeeIds];
  const types = variableTypeFacts(await ctx.db.select().from(hrVariablePayTypes).orderBy(asc(hrVariablePayTypes.position), asc(hrVariablePayTypes.name), asc(hrVariablePayTypes._id)));
  if (types.length === 0) return nothingLoaded<VariableStepData>();
  const byLabel = types.some((type) => type.active && type.basis === "per_shift_label");
  const byRole = types.some((type) => type.active && type.basis !== "manual" && (type.appliesTo.roleIds?.length ?? 0) > 0);
  const [people, shifts, entries] = await Promise.all([
    ctx.db.select({ _id: employees._id, departmentId: employees.departmentId, jobTitle: employees.jobTitle, userId: employees.userId }).from(employees).where(inArray(employees._id, ids)),
    byLabel
      ? ctx.db
          .select({ employeeId: hrShifts.employeeId, day: hrShifts.day, label: hrShifts.label })
          .from(hrShifts)
          .where(and(inArray(hrShifts.employeeId, ids), eq(hrShifts.status, "published"), isNotNull(hrShifts.label), gte(hrShifts.day, ctx.run.period.from), lte(hrShifts.day, ctx.run.period.to)))
      : Promise.resolve([]),
    ctx.db
      .select({ _id: hrVariablePayEntries._id, employeeId: hrVariablePayEntries.employeeId, typeId: hrVariablePayEntries.typeId, day: hrVariablePayEntries.day, quantity: hrVariablePayEntries.quantity, amount: hrVariablePayEntries.amount })
      .from(hrVariablePayEntries)
      .where(and(inArray(hrVariablePayEntries.employeeId, ids), eq(hrVariablePayEntries.status, "pending"), lte(hrVariablePayEntries.day, ctx.run.period.to)))
      .orderBy(asc(hrVariablePayEntries.day), asc(hrVariablePayEntries.createdAt), asc(hrVariablePayEntries._id)),
  ]);
  const rolesOf = new Map<string, string[]>();
  const userIds = people.map((person) => person.userId).filter((id): id is string => Boolean(id));
  if (byRole && userIds.length) {
    const [main, extra] = await Promise.all([
      ctx.db.select({ userId: users.id, roleId: users.roleId }).from(users).where(inArray(users.id, userIds)),
      ctx.db.select({ userId: userExtraRoles.userId, roleId: userExtraRoles.roleId }).from(userExtraRoles).where(inArray(userExtraRoles.userId, userIds)),
    ]);
    for (const row of [...main, ...extra]) if (row.roleId) rolesOf.set(row.userId, [...(rolesOf.get(row.userId) ?? []), row.roleId]);
  }
  const data = new Map<string, VariableStepData>();
  for (const person of people) {
    data.set(person._id, {
      person: { id: person._id, departmentId: person.departmentId ?? null, jobTitle: person.jobTitle ?? null, roleIds: person.userId ? (rolesOf.get(person.userId) ?? []) : [] },
      types,
      shifts: [],
      entries: [],
    });
  }
  for (const shift of shifts) if (shift.label) data.get(shift.employeeId)?.shifts.push({ day: shift.day, label: shift.label });
  for (const entry of entries) data.get(entry.employeeId)?.entries.push({ id: entry._id, typeId: entry.typeId, day: entry.day, quantity: entry.quantity ?? null, amount: entry.amount });
  return data;
};

/** The lines the step adds to one person's pay, from what is already on it. Pure. */
export const apply: PayStepApply<VariableStepData> = (ctx) => {
  const data = ctx.data;
  if (!data || ctx.runKind !== "regular" || !hrFeatureOn(ctx.hr, "variablePay")) return NO_PAY_STEP_LINES;
  const from = ctx.employee.hireDate > ctx.period.from ? ctx.employee.hireDate : ctx.period.from;
  const to = ctx.employee.endDate && ctx.employee.endDate < ctx.period.to ? ctx.employee.endDate : ctx.period.to;
  const within = (day: string) => day >= from && day <= to;
  const lines = variablePayLines(data.types, data.person, {
    workedDays: ctx.time.days.filter((day) => within(day.day)),
    labelledShifts: data.shifts.filter((shift) => within(shift.day)),
    entries: data.entries,
  });
  if (lines.length === 0) return NO_PAY_STEP_LINES;
  return {
    items: lines.map((line) => ({ section: line.section, kind: "variable", name: line.name, quantity: line.quantity, rate: line.rate, amount: line.amount, accountId: line.accountId })),
    warnings: [],
  };
};
