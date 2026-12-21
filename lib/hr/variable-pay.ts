import "server-only";

import { and, asc, desc, eq, gte, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { audit } from "@/lib/audit";
import { parseCsv } from "@/lib/catalog/csv";
import { isDay } from "@/lib/dates/business-time";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { hrDay } from "@/lib/hr/hr-time";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import type { HrAppliesTo, VariablePayBasis, VariablePayEntrySource, VariablePayEntryStatus } from "@/lib/hr/hr-values";
import { employeesInScope } from "@/lib/hr/leave-requests";
import { payAccountOptions, requirePayLineAccount, type PayAccountOptions } from "@/lib/hr/pay-accounts";
import { payPeriodOf } from "@/lib/hr/pay-calc";
import { entryAmount, VARIABLE_PAY_LIMITS } from "@/lib/hr/variable-pay-rules";
import type {
  VariablePayEntryInput,
  VariablePayEntryPatch,
  VariablePayEntryQueryInput,
  VariablePayGridInput,
  VariablePayTypeInput,
  VariablePayTypePatch,
} from "@/lib/hr/variable-pay-schemas";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employees, hrDepartments, hrVariablePayEntries, hrVariablePayTypes, payRunItems, payRunLines, payRuns } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Variable pay (docs/HRM2_PLAN.md §4.6, E3, Q16): HR → Payroll → Variable pay.
 *
 * - Types: an earning or a deduction worked out by the days present, by the
 *   shifts with a label, by the hours, or given by hand (`manual`). A type is
 *   switched off, never deleted, once it has entries.
 * - Entries of a manual type: one at a time, a grid of a day (people in rows,
 *   types in columns), or a CSV file (code, type, day, quantity, amount). Each
 *   waits `pending` for the next regular pay run (lib/hr/pay-steps/variable.ts
 *   adds one line per type); approving the run marks them `applied` with that
 *   line, voiding it puts them back to `pending`, as one-off lines are. Only a
 *   pending entry is changed or cancelled.
 * - `hr.view_pay` sees them, `hr.manage_variable_pay` changes them; someone
 *   bound to some branches sees and gives only their people's.
 * - The activity log names the person, the type and the day, never an amount.
 */

const VIEW = "hr.view_pay";
const MANAGE = "hr.manage_variable_pay";
const LIST_LIMIT = 500;

type Viewer = Pick<HrActor, "isOwner" | "permissions" | "scope">;

const canManage = (viewer: Pick<HrActor, "isOwner" | "permissions">) => hrCan(viewer, MANAGE);

function assertCanView(viewer: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(viewer, VIEW)) throw new AuthorizationError("You cannot see pay");
}

function assertCanManage(viewer: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!canManage(viewer)) throw new AuthorizationError("You cannot give variable pay");
}

// ---------------------------------------------------------------------------
// Types

export interface VariablePayTypeView {
  id: string;
  name: string;
  section: "earning" | "deduction";
  basis: VariablePayBasis;
  rate: number | null;
  shiftLabel: string | null;
  accountId: string | null;
  taxable: boolean;
  pfBase: boolean;
  appliesTo: HrAppliesTo;
  active: boolean;
  /** Entries waiting for a pay run. */
  pending: number;
}

type TypeRow = typeof hrVariablePayTypes.$inferSelect;

const typeViewOf = (row: TypeRow, pending = 0): VariablePayTypeView => ({
  id: row._id,
  name: row.name,
  section: row.section === "deduction" ? "deduction" : "earning",
  basis: row.basis,
  rate: row.rate ?? null,
  shiftLabel: row.shiftLabel ?? null,
  accountId: row.accountId ?? null,
  taxable: row.taxable,
  pfBase: row.pfBase,
  appliesTo: row.appliesTo,
  active: row.isActive,
  pending,
});

export interface VariablePayTypeList {
  types: VariablePayTypeView[];
  currency: string;
  canManage: boolean;
}

export async function listVariablePayTypes(viewer: Viewer): Promise<VariablePayTypeList> {
  assertCanView(viewer);
  const { currency } = await accountingContext();
  const [rows, counts] = await Promise.all([
    getDb().select().from(hrVariablePayTypes).orderBy(asc(hrVariablePayTypes.position), asc(hrVariablePayTypes.name), asc(hrVariablePayTypes._id)),
    getDb()
      .select({ typeId: hrVariablePayEntries.typeId, count: sql<number>`count(*)::int` })
      .from(hrVariablePayEntries)
      .where(eq(hrVariablePayEntries.status, "pending"))
      .groupBy(hrVariablePayEntries.typeId),
  ]);
  const pendingOf = new Map(counts.map((row) => [row.typeId, Number(row.count)]));
  return { types: rows.map((row) => typeViewOf(row, pendingOf.get(row._id) ?? 0)), currency, canManage: canManage(viewer) };
}

function cleanAppliesTo(value: VariablePayTypeInput["appliesTo"]): HrAppliesTo {
  if (!value || value.everyone) return { everyone: true };
  const list = <T>(items: T[] | undefined) => (items && items.length ? [...new Set(items)] : undefined);
  return { everyone: false, departmentIds: list(value.departmentIds), jobTitles: list(value.jobTitles), roleIds: list(value.roleIds), employeeIds: list(value.employeeIds) };
}

/** A type's fields checked together: an automatic type needs a rate, a shift type its label, and the name is its own. */
async function checkedType(input: VariablePayTypeInput, id: string | null) {
  const name = input.name.trim();
  const rate = input.rate ?? null;
  const shiftLabel = input.shiftLabel?.trim() || null;
  if (input.basis !== "manual" && (rate === null || rate <= 0)) throw new ValidationError({ rate: ["Enter the amount a day, a shift or an hour"] });
  if (input.basis === "per_shift_label" && !shiftLabel) throw new ValidationError({ shiftLabel: ["Enter the shift label it counts"] });
  const [clash] = await getDb()
    .select({ _id: hrVariablePayTypes._id })
    .from(hrVariablePayTypes)
    .where(and(sql`lower(${hrVariablePayTypes.name}) = ${name.toLowerCase()}`, id ? ne(hrVariablePayTypes._id, id) : undefined))
    .limit(1);
  if (clash) throw new ValidationError({ name: ["Another type has this name"] });
  return {
    name,
    section: input.section,
    basis: input.basis,
    rate,
    shiftLabel: input.basis === "per_shift_label" ? shiftLabel : null,
    accountId: await requirePayLineAccount(input.section, input.accountId ?? null),
    taxable: input.taxable ?? true,
    pfBase: input.pfBase ?? false,
    appliesTo: cleanAppliesTo(input.appliesTo),
    isActive: input.active ?? true,
  };
}

export async function createVariablePayType(actor: HrActor, input: VariablePayTypeInput): Promise<VariablePayTypeView> {
  assertCanManage(actor);
  const values = await checkedType(input, null);
  const [last] = await getDb().select({ position: sql<number>`coalesce(max(${hrVariablePayTypes.position}), -1)::int` }).from(hrVariablePayTypes);
  const [row] = await getDb()
    .insert(hrVariablePayTypes)
    .values({ ...values, position: Number(last?.position ?? -1) + 1 })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "variablePayType",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { summary: `Added the variable pay type ${row!.name}`, after: { section: row!.section, basis: row!.basis, active: row!.isActive } },
  });
  return typeViewOf(row!);
}

export async function updateVariablePayType(actor: HrActor, id: string, patch: VariablePayTypePatch): Promise<VariablePayTypeView> {
  assertCanManage(actor);
  if (!isValidId(id)) throw new NotFoundError("Variable pay type");
  const [before] = await getDb().select().from(hrVariablePayTypes).where(eq(hrVariablePayTypes._id, id)).limit(1);
  if (!before) throw new NotFoundError("Variable pay type");
  const current = typeViewOf(before);
  const merged: VariablePayTypeInput = {
    name: patch.name ?? current.name,
    section: patch.section ?? current.section,
    basis: patch.basis ?? current.basis,
    rate: patch.rate !== undefined ? patch.rate : current.rate,
    shiftLabel: patch.shiftLabel !== undefined ? patch.shiftLabel : current.shiftLabel,
    accountId: patch.accountId !== undefined ? patch.accountId : current.accountId,
    taxable: patch.taxable ?? current.taxable,
    pfBase: patch.pfBase ?? current.pfBase,
    appliesTo: patch.appliesTo ?? current.appliesTo,
    active: patch.active ?? current.active,
  };
  if (merged.basis !== current.basis || merged.section !== current.section) {
    const [used] = await getDb().select({ _id: hrVariablePayEntries._id }).from(hrVariablePayEntries).where(eq(hrVariablePayEntries.typeId, id)).limit(1);
    if (used) throw new ConflictError("This type has entries: add a new type instead of changing how it works");
  }
  const values = await checkedType(merged, id);
  const [row] = await getDb().update(hrVariablePayTypes).set(values).where(eq(hrVariablePayTypes._id, id)).returning();
  const changed = (Object.keys(values) as Array<keyof typeof values>).filter((key) => JSON.stringify(values[key]) !== JSON.stringify(before[key]));
  if (changed.length) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "variablePayType",
      resourceId: id,
      resourceName: row!.name,
      // Which fields changed, never the money (P34).
      changes: { summary: `Changed the variable pay type ${row!.name}: ${changed.join(", ")}`, after: { fields: changed, active: row!.isActive } },
    });
  }
  return typeViewOf(row!);
}

// ---------------------------------------------------------------------------
// Entries

export interface VariablePayEntryView {
  id: string;
  employee: { id: string; code: string; name: string };
  type: { id: string; name: string; section: "earning" | "deduction" };
  day: string;
  quantity: number | null;
  amount: number;
  note: string | null;
  status: VariablePayEntryStatus;
  source: VariablePayEntrySource;
  payRun: { id: string; number: string } | null;
  by: string | null;
  createdAt: string;
}

export interface VariablePayEntryList {
  items: VariablePayEntryView[];
  currency: string;
  truncated: boolean;
  canManage: boolean;
}

async function entryViews(where: SQL | undefined, limit = LIST_LIMIT + 1): Promise<VariablePayEntryView[]> {
  const rows = await getDb()
    .select({
      entry: hrVariablePayEntries,
      code: employees.code,
      name: employees.name,
      typeName: hrVariablePayTypes.name,
      section: hrVariablePayTypes.section,
      runId: payRuns._id,
      runNumber: payRuns.number,
    })
    .from(hrVariablePayEntries)
    .innerJoin(employees, eq(employees._id, hrVariablePayEntries.employeeId))
    .innerJoin(hrVariablePayTypes, eq(hrVariablePayTypes._id, hrVariablePayEntries.typeId))
    .leftJoin(payRunItems, eq(payRunItems._id, hrVariablePayEntries.payRunItemId))
    .leftJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
    .leftJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(where)
    .orderBy(desc(hrVariablePayEntries.day), asc(employees.name), desc(hrVariablePayEntries.createdAt), desc(hrVariablePayEntries._id))
    .limit(limit);
  return rows.map((row) => ({
    id: row.entry._id,
    employee: { id: row.entry.employeeId, code: row.code, name: row.name },
    type: { id: row.entry.typeId, name: row.typeName, section: row.section === "deduction" ? "deduction" : "earning" },
    day: row.entry.day,
    quantity: row.entry.quantity ?? null,
    amount: row.entry.amount,
    note: row.entry.note ?? null,
    status: row.entry.status,
    source: row.entry.source,
    payRun: row.runId && row.runNumber ? { id: row.runId, number: row.runNumber } : null,
    by: row.entry.createdByName ?? null,
    createdAt: row.entry.createdAt.toISOString(),
  }));
}

export async function listVariablePayEntries(viewer: Viewer, query: VariablePayEntryQueryInput): Promise<VariablePayEntryList> {
  assertCanView(viewer);
  const { currency } = await accountingContext();
  const status = query.status ?? "pending";
  const items = await entryViews(
    and(
      employeesInScope(viewer.scope),
      status === "all" ? undefined : eq(hrVariablePayEntries.status, status),
      query.from ? gte(hrVariablePayEntries.day, query.from) : undefined,
      query.to ? lte(hrVariablePayEntries.day, query.to) : undefined,
      query.employeeId ? eq(hrVariablePayEntries.employeeId, query.employeeId) : undefined,
      query.typeId ? eq(hrVariablePayEntries.typeId, query.typeId) : undefined,
    ),
  );
  return { items: items.slice(0, LIST_LIMIT), currency, truncated: items.length > LIST_LIMIT, canManage: canManage(viewer) };
}

async function manualType(id: string): Promise<TypeRow> {
  const [type] = isValidId(id) ? await getDb().select().from(hrVariablePayTypes).where(eq(hrVariablePayTypes._id, id)).limit(1) : [];
  if (!type) throw new ValidationError({ typeId: ["Choose the type"] });
  if (type.basis !== "manual") throw new ValidationError({ typeId: ["This type is worked out by the pay run; only a type given by hand takes entries"] });
  return type;
}

async function personInScope(viewer: Pick<HrActor, "scope">, employeeId: string) {
  const [person] = isValidId(employeeId)
    ? await getDb()
        .select({ _id: employees._id, code: employees.code, name: employees.name, hireDate: employees.hireDate, endDate: employees.endDate })
        .from(employees)
        .where(and(eq(employees._id, employeeId), employeesInScope(viewer.scope)))
        .limit(1)
    : [];
  if (!person) throw new NotFoundError("Employee");
  return person;
}

/** The money and quantity an entry keeps, rounded to the currency; refused when there is no amount or it is nothing. */
function entryMoney(type: Pick<TypeRow, "rate">, input: { quantity?: number | null; amount?: number | null }, currency: string) {
  const quantity = input.quantity ?? null;
  const raw = entryAmount({ rate: type.rate ?? null }, { quantity, amount: input.amount ?? null });
  if (raw === null) throw new ValidationError({ amount: [type.rate === null ? "Enter the amount" : "Enter how many or the amount"] });
  const amount = quantizeToCurrency(raw, currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter more than nothing"] });
  return { quantity, amount };
}

export async function addVariablePayEntry(actor: HrActor, input: VariablePayEntryInput): Promise<VariablePayEntryView> {
  assertCanManage(actor);
  const { currency } = await accountingContext();
  const [type, person] = await Promise.all([manualType(input.typeId), personInScope(actor, input.employeeId)]);
  if (!isDay(input.day)) throw new ValidationError({ day: ["Choose a date"] });
  const money = entryMoney(type, input, currency);
  const [row] = await getDb()
    .insert(hrVariablePayEntries)
    .values({ employeeId: person._id, typeId: type._id, day: input.day, ...money, note: input.note?.trim() || null, source: "manual", createdByUserId: actor.id, createdByName: actor.name })
    .returning({ _id: hrVariablePayEntries._id });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "variablePayEntry",
    resourceId: row!._id,
    resourceName: `${person.name} (${person.code})`,
    changes: { summary: `Gave ${person.name} ${type.name} for ${input.day}`, after: { employee: person.code, type: type.name, day: input.day } },
  });
  return (await entryViews(eq(hrVariablePayEntries._id, row!._id), 1))[0]!;
}

async function pendingEntry(viewer: Pick<HrActor, "scope">, id: string) {
  const [row] = isValidId(id)
    ? await getDb()
        .select({ entry: hrVariablePayEntries, code: employees.code, name: employees.name })
        .from(hrVariablePayEntries)
        .innerJoin(employees, eq(employees._id, hrVariablePayEntries.employeeId))
        .where(and(eq(hrVariablePayEntries._id, id), employeesInScope(viewer.scope)))
        .limit(1)
    : [];
  if (!row) throw new NotFoundError("Variable pay entry");
  if (row.entry.status !== "pending") throw new ConflictError(row.entry.status === "applied" ? "This entry was paid by an approved pay run; void the run to change it" : "This entry was cancelled");
  return row;
}

export async function updateVariablePayEntry(actor: HrActor, id: string, patch: VariablePayEntryPatch): Promise<VariablePayEntryView> {
  assertCanManage(actor);
  const { currency } = await accountingContext();
  const found = await pendingEntry(actor, id);
  const type = await manualType(found.entry.typeId);
  const day = patch.day ?? found.entry.day;
  if (!isDay(day)) throw new ValidationError({ day: ["Choose a date"] });
  const quantity = patch.quantity !== undefined ? patch.quantity : found.entry.quantity;
  // A new quantity on a type with a rate works the amount out again unless an amount comes with it.
  const amount = patch.amount !== undefined ? patch.amount : patch.quantity !== undefined && type.rate !== null ? null : found.entry.amount;
  const money = entryMoney(type, { quantity, amount }, currency);
  const [updated] = await getDb()
    .update(hrVariablePayEntries)
    .set({ day, ...money, note: patch.note !== undefined ? patch.note?.trim() || null : found.entry.note })
    .where(and(eq(hrVariablePayEntries._id, id), eq(hrVariablePayEntries.status, "pending")))
    .returning({ _id: hrVariablePayEntries._id });
  if (!updated) throw new ConflictError("This entry changed meanwhile: reload and try again");
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "variablePayEntry",
    resourceId: id,
    resourceName: `${found.name} (${found.code})`,
    changes: { summary: `Changed ${found.name}'s ${type.name} for ${day}`, after: { employee: found.code, type: type.name, day } },
  });
  return (await entryViews(eq(hrVariablePayEntries._id, id), 1))[0]!;
}

export async function cancelVariablePayEntry(actor: HrActor, id: string): Promise<VariablePayEntryView> {
  assertCanManage(actor);
  const found = await pendingEntry(actor, id);
  const [type] = await getDb().select({ name: hrVariablePayTypes.name }).from(hrVariablePayTypes).where(eq(hrVariablePayTypes._id, found.entry.typeId)).limit(1);
  const [updated] = await getDb()
    .update(hrVariablePayEntries)
    .set({ status: "cancelled" })
    .where(and(eq(hrVariablePayEntries._id, id), eq(hrVariablePayEntries.status, "pending")))
    .returning({ _id: hrVariablePayEntries._id });
  if (!updated) throw new ConflictError("This entry changed meanwhile: reload and try again");
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "variablePayEntry",
    resourceId: id,
    resourceName: `${found.name} (${found.code})`,
    changes: { summary: `Cancelled ${found.name}'s ${type?.name ?? "variable pay"} for ${found.entry.day}`, before: { status: "pending" }, after: { status: "cancelled" } },
  });
  return (await entryViews(eq(hrVariablePayEntries._id, id), 1))[0]!;
}

// ---------------------------------------------------------------------------
// The grid: people in rows, the hand-given types in columns, one day

export interface VariablePayGridCell {
  employeeId: string;
  typeId: string;
  entryId: string;
  quantity: number | null;
  amount: number;
  status: VariablePayEntryStatus;
}

export interface VariablePayGrid {
  day: string;
  currency: string;
  types: Array<{ id: string; name: string; section: "earning" | "deduction"; rate: number | null }>;
  people: Array<{ id: string; code: string; name: string }>;
  cells: VariablePayGridCell[];
  truncated: boolean;
  canManage: boolean;
}

/** The day the grid opens on: the last day of the current monthly pay period. */
async function defaultGridDay(): Promise<string> {
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(new Date(), await businessTimeZone(settings));
  return payPeriodOf("monthly", today, hr)?.to ?? today;
}

export async function variablePayGrid(viewer: Viewer, query: { day?: string }): Promise<VariablePayGrid> {
  assertCanView(viewer);
  const { currency } = await accountingContext();
  const day = query.day && isDay(query.day) ? query.day : await defaultGridDay();
  const [types, people] = await Promise.all([
    getDb()
      .select()
      .from(hrVariablePayTypes)
      .where(and(eq(hrVariablePayTypes.basis, "manual"), eq(hrVariablePayTypes.isActive, true)))
      .orderBy(asc(hrVariablePayTypes.position), asc(hrVariablePayTypes.name), asc(hrVariablePayTypes._id)),
    getDb()
      .select({ id: employees._id, code: employees.code, name: employees.name })
      .from(employees)
      .where(and(employeesInScope(viewer.scope), lte(employees.hireDate, day), sql`(${employees.endDate} is null or ${employees.endDate} >= ${day})`))
      .orderBy(asc(employees.name), asc(employees.code))
      .limit(LIST_LIMIT + 1),
  ]);
  const shown = people.slice(0, LIST_LIMIT);
  const cells: VariablePayGridCell[] = [];
  if (types.length && shown.length) {
    const rows = await getDb()
      .select()
      .from(hrVariablePayEntries)
      .where(
        and(
          eq(hrVariablePayEntries.day, day),
          ne(hrVariablePayEntries.status, "cancelled"),
          inArray(hrVariablePayEntries.typeId, types.map((type) => type._id)),
          inArray(hrVariablePayEntries.employeeId, shown.map((person) => person.id)),
        ),
      )
      .orderBy(asc(hrVariablePayEntries.createdAt), asc(hrVariablePayEntries._id));
    const seen = new Set<string>();
    // A pending entry is the cell's (it can change); else the paid one shows, locked.
    for (const row of [...rows.filter((entry) => entry.status === "pending"), ...rows.filter((entry) => entry.status !== "pending")]) {
      const key = `${row.employeeId}|${row.typeId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cells.push({ employeeId: row.employeeId, typeId: row.typeId, entryId: row._id, quantity: row.quantity ?? null, amount: row.amount, status: row.status });
    }
  }
  return {
    day,
    currency,
    types: types.map((type) => ({ id: type._id, name: type.name, section: type.section === "deduction" ? "deduction" : "earning", rate: type.rate ?? null })),
    people: shown,
    cells,
    truncated: people.length > LIST_LIMIT,
    canManage: canManage(viewer),
  };
}

export interface VariablePayGridResult {
  added: number;
  changed: number;
  cancelled: number;
  /** Cells whose entry a pay run already paid: left as they were. */
  locked: number;
}

/** Saves the cells typed into the grid: a new pending entry, a changed one, or (empty) one cancelled. One activity log row. */
export async function saveVariablePayGrid(actor: HrActor, input: VariablePayGridInput): Promise<VariablePayGridResult> {
  assertCanManage(actor);
  const { currency } = await accountingContext();
  if (!isDay(input.day)) throw new ValidationError({ day: ["Choose a date"] });
  const typeIds = [...new Set(input.cells.map((cell) => cell.typeId))];
  const employeeIds = [...new Set(input.cells.map((cell) => cell.employeeId))];
  const [types, people] = await Promise.all([
    getDb().select().from(hrVariablePayTypes).where(inArray(hrVariablePayTypes._id, typeIds.filter(isValidId))),
    getDb().select({ _id: employees._id }).from(employees).where(and(inArray(employees._id, employeeIds.filter(isValidId)), employeesInScope(actor.scope))),
  ]);
  const typeOf = new Map(types.map((type) => [type._id, type]));
  const known = new Set(people.map((person) => person._id));
  input.cells.forEach((cell, index) => {
    const type = typeOf.get(cell.typeId);
    if (!type || type.basis !== "manual") throw new ValidationError({ [`cells.${index}.typeId`]: ["Choose a type given by hand"] });
    if (!known.has(cell.employeeId)) throw new NotFoundError("Employee");
  });
  const result: VariablePayGridResult = { added: 0, changed: 0, cancelled: 0, locked: 0 };
  await withTransaction("hr.variable_pay.grid", async (tx) => {
    const existing = await tx
      .select()
      .from(hrVariablePayEntries)
      .where(and(eq(hrVariablePayEntries.day, input.day), ne(hrVariablePayEntries.status, "cancelled"), inArray(hrVariablePayEntries.typeId, typeIds), inArray(hrVariablePayEntries.employeeId, employeeIds)))
      .orderBy(asc(hrVariablePayEntries.createdAt), asc(hrVariablePayEntries._id));
    for (const cell of input.cells) {
      const type = typeOf.get(cell.typeId)!;
      const own = existing.filter((entry) => entry.employeeId === cell.employeeId && entry.typeId === cell.typeId);
      const pending = own.find((entry) => entry.status === "pending");
      const empty = cell.quantity === null && cell.amount === null;
      if (!pending && own.length) {
        result.locked += 1;
        continue;
      }
      if (empty) {
        if (pending) {
          await tx.update(hrVariablePayEntries).set({ status: "cancelled" }).where(and(eq(hrVariablePayEntries._id, pending._id), eq(hrVariablePayEntries.status, "pending")));
          result.cancelled += 1;
        }
        continue;
      }
      const money = entryMoney(type, cell, currency);
      if (pending) {
        if (pending.amount === money.amount && (pending.quantity ?? null) === money.quantity) continue;
        await tx.update(hrVariablePayEntries).set(money).where(and(eq(hrVariablePayEntries._id, pending._id), eq(hrVariablePayEntries.status, "pending")));
        result.changed += 1;
      } else {
        await tx.insert(hrVariablePayEntries).values({ employeeId: cell.employeeId, typeId: type._id, day: input.day, ...money, source: "manual", createdByUserId: actor.id, createdByName: actor.name });
        result.added += 1;
      }
    }
  });
  if (result.added + result.changed + result.cancelled > 0) {
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "variablePayEntry",
      resourceName: input.day,
      changes: { summary: `Variable pay for ${input.day}: ${result.added} added, ${result.changed} changed, ${result.cancelled} cancelled`, after: { day: input.day, ...result } },
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// CSV: code, type, day, quantity, amount (note)

export type VariablePayImportField = "code" | "type" | "day" | "quantity" | "amount" | "note";

export interface VariablePayImportRow {
  row: number;
  code: string;
  employeeName: string | null;
  type: string;
  day: string;
  quantity: number | null;
  amount: number | null;
  /** What is wrong with it, as `{ field, kind }` for the screen to word; none when it can be imported. */
  problem: { field: VariablePayImportField; kind: "missing" | "unknown" | "not_manual" | "invalid" | "not_employed" } | null;
}

export interface VariablePayImportResult {
  rows: VariablePayImportRow[];
  imported: number;
  problems: number;
}

const HEADER_FIELDS: Record<string, VariablePayImportField> = {
  code: "code",
  "employee code": "code",
  employee: "code",
  type: "type",
  day: "day",
  date: "day",
  quantity: "quantity",
  qty: "quantity",
  amount: "amount",
  note: "note",
};

export async function importVariablePayCsv(actor: HrActor, input: { csv: string; dryRun?: boolean }): Promise<VariablePayImportResult> {
  assertCanManage(actor);
  const { currency } = await accountingContext();
  const parsed = parseCsv(input.csv);
  const fields = new Map(parsed.headers.map((header) => [header, HEADER_FIELDS[header.trim().toLowerCase()]]));
  const has = (field: VariablePayImportField) => [...fields.values()].includes(field);
  if (!has("code") || !has("type") || !has("day") || (!has("amount") && !has("quantity"))) {
    throw new ValidationError({ csv: ["The file needs the columns code, type, day, and quantity or amount"] });
  }
  if (parsed.records.length === 0) throw new ValidationError({ csv: ["The file has no rows"] });
  if (parsed.records.length > VARIABLE_PAY_LIMITS.csvRows) throw new ValidationError({ csv: [`At most ${VARIABLE_PAY_LIMITS.csvRows} rows at a time`] });

  const [types, people] = await Promise.all([
    getDb().select().from(hrVariablePayTypes),
    getDb()
      .select({ _id: employees._id, code: employees.code, name: employees.name, hireDate: employees.hireDate, endDate: employees.endDate })
      .from(employees)
      .where(employeesInScope(actor.scope)),
  ]);
  const typeByName = new Map(types.map((type) => [type.name.trim().toLowerCase(), type]));
  const personByCode = new Map(people.map((person) => [person.code.trim().toLowerCase(), person]));
  const number = (text: string): number | null | undefined => {
    if (!text) return null;
    const value = Number(text.replace(/,/g, ""));
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  };

  const ready: Array<typeof hrVariablePayEntries.$inferInsert> = [];
  const rows = parsed.records.map((record): VariablePayImportRow => {
    const value = (field: VariablePayImportField) => {
      for (const [header, name] of fields) if (name === field) return (record.values[header] ?? "").trim();
      return "";
    };
    const code = value("code");
    const typeName = value("type");
    const day = value("day");
    const quantity = number(value("quantity"));
    const amount = number(value("amount"));
    const person = personByCode.get(code.toLowerCase());
    const type = typeByName.get(typeName.toLowerCase());
    const row: VariablePayImportRow = { row: record.row, code, employeeName: person?.name ?? null, type: type?.name ?? typeName, day, quantity: quantity ?? null, amount: null, problem: null };
    const fail = (field: VariablePayImportField, kind: NonNullable<VariablePayImportRow["problem"]>["kind"]) => ({ ...row, problem: { field, kind } });
    if (!code) return fail("code", "missing");
    if (!person) return fail("code", "unknown");
    if (!typeName) return fail("type", "missing");
    if (!type) return fail("type", "unknown");
    if (type.basis !== "manual") return fail("type", "not_manual");
    if (!isDay(day)) return fail("day", day ? "invalid" : "missing");
    if (day < person.hireDate || (person.endDate && day > person.endDate)) return fail("day", "not_employed");
    if (quantity === undefined) return fail("quantity", "invalid");
    if (amount === undefined) return fail("amount", "invalid");
    const raw = entryAmount({ rate: type.rate ?? null }, { quantity, amount });
    const money = raw === null ? 0 : quantizeToCurrency(raw, currency);
    if (raw === null) return fail("amount", "missing");
    if (!(money > 0) || money > VARIABLE_PAY_LIMITS.amount) return fail("amount", "invalid");
    const note = value("note").slice(0, VARIABLE_PAY_LIMITS.note) || null;
    ready.push({ employeeId: person._id, typeId: type._id, day, quantity: quantity ?? null, amount: money, note, source: "csv", createdByUserId: actor.id, createdByName: actor.name });
    return { ...row, amount: money };
  });
  const problems = rows.filter((row) => row.problem).length;
  if (input.dryRun || problems > 0) {
    if (!input.dryRun) {
      const error = new ApiError("Some rows cannot be imported: fix them and try again", 422, "VARIABLE_PAY_IMPORT_INVALID");
      error.details = { rows: rows.filter((row) => row.problem).slice(0, 50) };
      throw error;
    }
    return { rows, imported: 0, problems };
  }
  await withTransaction("hr.variable_pay.import", async (tx) => {
    for (let index = 0; index < ready.length; index += 500) await tx.insert(hrVariablePayEntries).values(ready.slice(index, index + 500));
  });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "variablePayEntry",
    resourceName: "CSV",
    changes: { summary: `Imported ${ready.length} variable pay ${ready.length === 1 ? "entry" : "entries"} from a file`, after: { rows: ready.length } },
  });
  return { rows, imported: ready.length, problems: 0 };
}

// ---------------------------------------------------------------------------
// The screens' choices

export interface VariablePayOptions {
  accounts: PayAccountOptions;
  departments: Array<{ id: string; name: string }>;
  people: Array<{ id: string; code: string; name: string }>;
}

export async function variablePayOptions(viewer: Viewer): Promise<VariablePayOptions> {
  assertCanView(viewer);
  const [accounts, departments, people] = await Promise.all([
    payAccountOptions(),
    getDb().select({ id: hrDepartments._id, name: hrDepartments.name }).from(hrDepartments).orderBy(asc(hrDepartments.name)),
    getDb()
      .select({ id: employees._id, code: employees.code, name: employees.name })
      .from(employees)
      .where(and(employeesInScope(viewer.scope), eq(employees.status, "active")))
      .orderBy(asc(employees.name), asc(employees.code))
      .limit(2000),
  ]);
  return { accounts, departments, people };
}

// ---------------------------------------------------------------------------
// The pay run: approving applies the entries a line paid, voiding releases them

interface RunForEntries {
  periodEnd: string;
  lines: ReadonlyArray<{
    employeeId: string;
    employeeName: string;
    items: ReadonlyArray<{ _id: string; section: string; kind: string; name: string; amount: number; source: string }>;
  }>;
}

/**
 * On approving a pay run (lib/hr/pay-runs.ts, in its transaction): each
 * hand-given type's line pays the person's pending entries of that type up to
 * the period's end, which become `applied` with the line. When the entries no
 * longer add up to the line (one was added, changed or cancelled after the
 * draft was worked out), or a type the draft named is gone, it refuses:
 * the run is worked out again first.
 */
export async function applyVariablePayEntries(tx: Tx, run: RunForEntries, currency: string): Promise<void> {
  const lines = run.lines.map((line) => ({ ...line, variable: line.items.filter((item) => item.kind === "variable" && item.source === "auto") })).filter((line) => line.variable.length);
  if (lines.length === 0) return;
  const types = await tx.select({ _id: hrVariablePayTypes._id, name: hrVariablePayTypes.name, basis: hrVariablePayTypes.basis }).from(hrVariablePayTypes);
  const typeByName = new Map(types.map((type) => [type.name, type]));
  const changed = (name: string) => new ConflictError(`Variable pay on ${name}'s line changed meanwhile: work the pay run out again`);
  const manualIds = types.filter((type) => type.basis === "manual").map((type) => type._id);
  const pending = manualIds.length
    ? await tx
        .select({ _id: hrVariablePayEntries._id, employeeId: hrVariablePayEntries.employeeId, typeId: hrVariablePayEntries.typeId, amount: hrVariablePayEntries.amount })
        .from(hrVariablePayEntries)
        .where(
          and(
            inArray(hrVariablePayEntries.employeeId, lines.map((line) => line.employeeId)),
            inArray(hrVariablePayEntries.typeId, manualIds),
            eq(hrVariablePayEntries.status, "pending"),
            lte(hrVariablePayEntries.day, run.periodEnd),
          ),
        )
    : [];
  for (const line of lines) {
    for (const item of line.variable) {
      const type = typeByName.get(item.name);
      if (!type) throw changed(line.employeeName);
      if (type.basis !== "manual") continue;
      const own = pending.filter((entry) => entry.employeeId === line.employeeId && entry.typeId === type._id);
      const total = quantizeToCurrency(own.reduce((sum, entry) => sum + entry.amount, 0), currency);
      if (own.length === 0 || total !== quantizeToCurrency(item.amount, currency)) throw changed(line.employeeName);
      const applied = await tx
        .update(hrVariablePayEntries)
        .set({ status: "applied", payRunItemId: item._id })
        .where(and(inArray(hrVariablePayEntries._id, own.map((entry) => entry._id)), eq(hrVariablePayEntries.status, "pending")))
        .returning({ id: hrVariablePayEntries._id });
      if (applied.length !== own.length) throw changed(line.employeeName);
    }
  }
}

/** On voiding an approved pay run: the entries its lines paid wait for the next run again. */
export async function releaseVariablePayEntries(tx: Tx, itemIds: readonly string[]): Promise<void> {
  if (itemIds.length === 0) return;
  await tx
    .update(hrVariablePayEntries)
    .set({ status: "pending", payRunItemId: null })
    .where(and(inArray(hrVariablePayEntries.payRunItemId, [...itemIds]), eq(hrVariablePayEntries.status, "applied")));
}
