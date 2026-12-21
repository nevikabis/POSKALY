import "server-only";

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { actorValues } from "@/lib/accounting/books-db";
import { accountLabels, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { businessDay } from "@/lib/dates/business-time";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { PayItemCalc, PayItemSection, PayType } from "@/lib/hr/hr-values";
import { loadPayEmployee, maskNumber, type PayEmployee } from "@/lib/hr/pay-access";
import { requirePayLineAccount } from "@/lib/hr/pay-accounts";
import { defaultProrate, editableFrom, isPayType, PAY_LIMITS, payItemProblems, rateOn } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeePayItems, employeePayRates, employees, payRunLines, payRuns } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * An employee's pay structure (docs/HRM_PLAN.md P23, §4.7): their rate from
 * a day on, their recurring pay lines, and the bank and tax details pay is
 * sent with.
 *
 * - **Rates** are never deleted: a new rate from a later day takes over, so an
 *   old pay run worked out again gives the same pay. A rate on a day that
 *   already has one replaces it.
 * - **Lines** (an allowance, a deduction, the business's own contribution)
 *   hold from one day to another.
 * - **Locked** (P16): nothing on or before the last day a pay run already
 *   approved paid this person through is changed; a new rate or line starts
 *   after it, and a line still running is ended rather than edited.
 *
 * Who: `hr.view_pay` sees it, `hr.run_payroll` changes it; someone bound to
 * some branches only for the employees of their branches. The activity log
 * says what changed and from when, never an amount, and bank and tax numbers
 * only as ••••1234 (P34).
 *
 * HRM2 (docs/HRM2_PLAN.md §4.11, Q21): while pay changes are switched on, a
 * rate that replaces one already set is a pay change, proposed and approved
 * (lib/hr/pay-changes.ts, which writes it here, `writeApprovedRate`); only
 * someone who approves pay changes sets it at once, and the activity log
 * says so. A first rate is set as before.
 */

const VIEW_PERMISSION = "hr.view_pay";
const EDIT_PERMISSION = "hr.run_payroll";

export interface PayRateView {
  id: string;
  effectiveFrom: string;
  payType: PayType;
  amount: number;
  overtimeHourlyRate: number | null;
  note: string | null;
  setBy: string | null;
  createdAt: string;
  /** On or before the last day an approved pay run paid: never changed. */
  locked: boolean;
}

export interface PayItemView {
  id: string;
  section: PayItemSection;
  name: string;
  calc: PayItemCalc;
  value: number;
  prorate: boolean;
  /** HRM2 Q18: counted as taxable income (Settings → HR → Income tax). */
  taxable: boolean;
  account: AccountLabel | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  position: number;
  /** Started on or before the last paid day: only its last day may change. */
  locked: boolean;
}

export interface PayDetails {
  bankAccountName: string | null;
  bankName: string | null;
  bankAccountNumber: string | null;
  bankRouting: string | null;
  taxId: string | null;
}

export interface EmployeePayView {
  employee: { id: string; code: string; name: string; status: "active" | "ended"; hireDate: string; endDate: string | null; payFrequency: string };
  currency: string;
  today: string;
  rates: PayRateView[];
  /** The rate that holds today, if any. */
  current: PayRateView | null;
  items: PayItemView[];
  details: PayDetails;
  /** The last day an approved pay run paid this person through; null when none has. */
  lockedThrough: string | null;
  can: { edit: boolean };
}

type Viewer = Pick<AccountingViewer, "permissions" | "scope">;

function assertCanView(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!hasPermission(viewer.permissions, VIEW_PERMISSION)) throw new AuthorizationError("You cannot see pay");
}

export function assertCanEditPay(actor: Pick<AccountingViewer, "permissions">): void {
  if (!hasPermission(actor.permissions, EDIT_PERMISSION)) throw new AuthorizationError("You cannot change pay");
}

const PAY_CHANGE_APPROVE = "hr.approve_pay_change";

/**
 * HRM2 §4.11: whether a new rate for someone who already has one is set at
 * once by someone who approves pay changes (true), or refused to everyone
 * else for a proposal (403 `PAY_CHANGE_NEEDED`). Off, or a first rate, it is
 * today's `hr.run_payroll` (false).
 */
async function directRateChange(actor: Pick<AccountingViewer, "permissions">, employeeId: string): Promise<boolean> {
  if (!hrFeatureOn((await getSettingsLean()).hr, "payChanges")) {
    assertCanEditPay(actor);
    return false;
  }
  const [rate] = isValidId(employeeId)
    ? await getDb().select({ _id: employeePayRates._id }).from(employeePayRates).where(eq(employeePayRates.employeeId, employeeId)).limit(1)
    : [];
  if (!rate) {
    assertCanEditPay(actor);
    return false;
  }
  if (hasPermission(actor.permissions, PAY_CHANGE_APPROVE)) return true;
  const error = new AuthorizationError("Pay changes are switched on: propose the new rate for someone to approve");
  error.code = "PAY_CHANGE_NEEDED";
  throw error;
}

function actorColumns<P extends string>(prefix: P, actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { [`${prefix}UserId`]: userId, [`${prefix}Name`]: name } as Record<`${P}UserId` | `${P}Name`, string | null>;
}

const text = (value: string | null | undefined, max: number) => value?.trim().slice(0, max) || null;

/**
 * The last day an approved pay run (approved, part paid or paid) paid this
 * person through (P16), or null. W2-B's pay runs write these rows.
 */
export async function payLockedThrough(employeeId: string, executor: Executor = getDb()): Promise<string | null> {
  const [row] = await executor
    .select({ through: sql<string | null>`max(${payRuns.periodEnd})::text` })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    // A bonus run (HRM2 E2) pays no days, so it locks none.
    .where(and(eq(payRunLines.employeeId, employeeId), eq(payRunLines.active, true), inArray(payRuns.status, ["approved", "part_paid", "paid"]), eq(payRuns.kind, "regular")));
  return row?.through ?? null;
}

function assertAfterLock(day: string, lockedThrough: string | null, field: string): void {
  if (lockedThrough && day <= lockedThrough) {
    throw new ValidationError({ [field]: [`A pay run already paid through ${lockedThrough}: choose ${editableFrom(lockedThrough)} or later`] });
  }
}

async function rateViews(employeeId: string, lockedThrough: string | null): Promise<PayRateView[]> {
  const rows = await getDb().select().from(employeePayRates).where(eq(employeePayRates.employeeId, employeeId)).orderBy(desc(employeePayRates.effectiveFrom));
  return rows.map((row) => ({
    id: row._id,
    effectiveFrom: row.effectiveFrom,
    payType: row.payType,
    amount: row.amount,
    overtimeHourlyRate: row.overtimeHourlyRate ?? null,
    note: row.note ?? null,
    setBy: row.setByName ?? null,
    createdAt: row.createdAt.toISOString(),
    locked: Boolean(lockedThrough && row.effectiveFrom <= lockedThrough),
  }));
}

async function itemViews(employeeId: string, lockedThrough: string | null): Promise<PayItemView[]> {
  const rows = await getDb()
    .select()
    .from(employeePayItems)
    .where(eq(employeePayItems.employeeId, employeeId))
    .orderBy(asc(employeePayItems.position), asc(employeePayItems.effectiveFrom), asc(employeePayItems._id));
  const accounts = await accountLabels(rows.map((row) => row.accountId));
  return rows.map((row) => ({
    id: row._id,
    section: row.section,
    name: row.name,
    calc: row.calc,
    value: row.value,
    prorate: row.prorate,
    taxable: row.taxable,
    account: row.accountId ? labelOf(accounts, row.accountId) : null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    position: row.position,
    locked: Boolean(lockedThrough && row.effectiveFrom <= lockedThrough),
  }));
}

export async function getEmployeePay(employeeId: string, viewer: AccountingViewer, now = new Date()): Promise<EmployeePayView> {
  assertCanView(viewer);
  const employee = await loadPayEmployee(employeeId, viewer.scope);
  const { currency, timezone } = await accountingContext();
  const lockedThrough = await payLockedThrough(employee._id);
  const [rates, items, [details]] = await Promise.all([
    rateViews(employee._id, lockedThrough),
    itemViews(employee._id, lockedThrough),
    getDb()
      .select({
        bankAccountName: employees.bankAccountName,
        bankName: employees.bankName,
        bankAccountNumber: employees.bankAccountNumber,
        bankRouting: employees.bankRouting,
        taxId: employees.taxId,
      })
      .from(employees)
      .where(eq(employees._id, employee._id)),
  ]);
  const today = businessDay(now, timezone);
  return {
    employee: {
      id: employee._id,
      code: employee.code,
      name: employee.name,
      status: employee.status,
      hireDate: employee.hireDate,
      endDate: employee.endDate,
      payFrequency: employee.payFrequency,
    },
    currency,
    today,
    rates,
    current: rateOn(rates, today),
    items,
    details: {
      bankAccountName: details?.bankAccountName ?? null,
      bankName: details?.bankName ?? null,
      bankAccountNumber: details?.bankAccountNumber ?? null,
      bankRouting: details?.bankRouting ?? null,
      taxId: details?.taxId ?? null,
    },
    lockedThrough,
    can: { edit: hasPermission(viewer.permissions, EDIT_PERMISSION) },
  };
}

const who = (employee: PayEmployee) => `${employee.name} (${employee.code})`;

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

export interface PayRateInput {
  effectiveFrom: string;
  payType: PayType;
  amount: number;
  overtimeHourlyRate?: number | null;
  note?: string | null;
}

/** Writes a rate in the caller's transaction: a new day adds one, a day that has one replaces it. */
async function writeRate(tx: Tx, employee: PayEmployee, input: PayRateInput, actor: Pick<AccountingActor, "userId" | "name">, currency: string): Promise<"added" | "replaced"> {
  const amount = quantizeToCurrency(Number(input.amount), currency);
  const overtime = input.overtimeHourlyRate === null || input.overtimeHourlyRate === undefined ? null : quantizeToCurrency(Number(input.overtimeHourlyRate), currency);
  const values = {
    payType: input.payType,
    amount,
    overtimeHourlyRate: overtime,
    note: text(input.note, PAY_LIMITS.note),
    ...actorColumns("setBy", actor),
    createdAt: new Date(),
  };
  const [existing] = await tx
    .select({ _id: employeePayRates._id })
    .from(employeePayRates)
    .where(and(eq(employeePayRates.employeeId, employee._id), eq(employeePayRates.effectiveFrom, input.effectiveFrom)))
    .limit(1);
  await tx
    .insert(employeePayRates)
    .values({ employeeId: employee._id, effectiveFrom: input.effectiveFrom, ...values })
    .onConflictDoUpdate({ target: [employeePayRates.employeeId, employeePayRates.effectiveFrom], set: values });
  return existing ? "replaced" : "added";
}

function checkRate(input: PayRateInput, employee: PayEmployee): void {
  if (!isPayType(input.payType)) throw new ValidationError({ payType: ["Choose monthly, hourly or daily"] });
  if (!(Number(input.amount) >= 0)) throw new ValidationError({ amount: ["Enter the rate"] });
  if (input.effectiveFrom < employee.hireDate) throw new ValidationError({ effectiveFrom: [`${employee.name} joined on ${employee.hireDate}: choose that day or later`] });
}

export async function setPayRate(employeeId: string, input: PayRateInput, actor: AccountingActor): Promise<EmployeePayView> {
  const direct = await directRateChange(actor, employeeId);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  checkRate(input, employee);
  const { currency } = await accountingContext();
  const outcome = await withTransaction("hr.pay.rate", async (tx) => {
    assertAfterLock(input.effectiveFrom, await payLockedThrough(employee._id, tx), "effectiveFrom");
    return writeRate(tx, employee, input, actor, currency);
  });
  // P34: what changed and from when, never the amount.
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: `employee_pay: ${outcome === "replaced" ? "rate replaced" : "rate changed"} for ${who(employee)}, from ${input.effectiveFrom} (${input.payType})${direct ? ", set at once while pay changes are on" : ""}`,
      after: { rateFrom: input.effectiveFrom, payType: input.payType, ...(direct ? { direct: true } : {}) },
    },
  });
  return getEmployeePay(employee._id, actor);
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export interface PayItemInput {
  section: PayItemSection;
  name: string;
  calc: PayItemCalc;
  value: number;
  prorate?: boolean;
  /** HRM2 Q18: counted as taxable income; on when not said. */
  taxable?: boolean;
  accountId?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

function checkItem(input: Partial<PayItemInput>): void {
  const problems = payItemProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(Object.fromEntries(Object.entries(problems).map(([field, message]) => [field, [message]])));
}

/** A line's value: an amount in the currency, or a percent to two places. */
function valueOf(calc: PayItemCalc, value: number, currency: string): number {
  return calc === "fixed" ? quantizeToCurrency(Number(value), currency) : Math.round(Number(value) * 100) / 100;
}

async function insertItems(tx: Tx, employeeId: string, inputs: PayItemInput[], currency: string): Promise<void> {
  if (inputs.length === 0) return;
  const [last] = await tx
    .select({ position: sql<number>`coalesce(max(${employeePayItems.position}), -1)` })
    .from(employeePayItems)
    .where(eq(employeePayItems.employeeId, employeeId));
  const start = Number(last?.position ?? -1) + 1;
  const rows = [];
  for (const [index, input] of inputs.entries()) {
    rows.push({
      employeeId,
      section: input.section,
      name: input.name.trim(),
      calc: input.calc,
      value: valueOf(input.calc, input.value, currency),
      prorate: input.prorate ?? defaultProrate(input.section),
      taxable: input.taxable ?? true,
      accountId: await requirePayLineAccount(input.section, input.accountId),
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo || null,
      position: start + index,
    });
  }
  await tx.insert(employeePayItems).values(rows);
}

export async function addPayItem(employeeId: string, input: PayItemInput, actor: AccountingActor): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  checkItem(input);
  const { currency } = await accountingContext();
  await withTransaction("hr.pay.item.add", async (tx) => {
    assertAfterLock(input.effectiveFrom, await payLockedThrough(employee._id, tx), "effectiveFrom");
    await insertItems(tx, employee._id, [input], currency);
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: `employee_pay: ${input.section} line "${input.name.trim()}" added for ${who(employee)}, from ${input.effectiveFrom}${input.effectiveTo ? ` to ${input.effectiveTo}` : ""}`,
      after: { line: input.name.trim(), section: input.section, calc: input.calc, from: input.effectiveFrom, to: input.effectiveTo || null },
    },
  });
  return getEmployeePay(employee._id, actor);
}

async function loadItem(employee: PayEmployee, itemId: string, executor: Executor = getDb()) {
  const [row] = isValidId(itemId)
    ? await executor.select().from(employeePayItems).where(and(eq(employeePayItems._id, itemId), eq(employeePayItems.employeeId, employee._id))).limit(1)
    : [];
  if (!row) throw new NotFoundError("Pay line");
  return row;
}

/**
 * Changes a line. One that started on or before the last paid day keeps
 * everything but its last day, which may move to the last paid day or later
 * (end it, and add the new terms as a new line).
 */
export async function updatePayItem(employeeId: string, itemId: string, input: Partial<PayItemInput>, actor: AccountingActor): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const { currency } = await accountingContext();
  const before = await loadItem(employee, itemId);
  const next = {
    section: input.section ?? before.section,
    name: input.name ?? before.name,
    calc: input.calc ?? before.calc,
    value: input.value ?? before.value,
    prorate: input.prorate ?? before.prorate,
    taxable: input.taxable ?? before.taxable,
    accountId: input.accountId === undefined ? before.accountId : input.accountId,
    effectiveFrom: input.effectiveFrom ?? before.effectiveFrom,
    effectiveTo: input.effectiveTo === undefined ? before.effectiveTo : input.effectiveTo || null,
  };
  checkItem(next);
  await withTransaction("hr.pay.item.update", async (tx) => {
    const lockedThrough = await payLockedThrough(employee._id, tx);
    if (lockedThrough && before.effectiveFrom <= lockedThrough) {
      const changed = (["section", "name", "calc", "value", "prorate", "taxable", "accountId", "effectiveFrom"] as const).filter(
        (key) => String(next[key] ?? "") !== String(before[key] ?? ""),
      );
      if (changed.length > 0) {
        throw new ValidationError({ [changed[0]!]: [`A pay run already paid this line through ${lockedThrough}: end it and add a new line from ${editableFrom(lockedThrough)}`] });
      }
      if (next.effectiveTo && next.effectiveTo < lockedThrough) {
        throw new ValidationError({ effectiveTo: [`A pay run already paid this line through ${lockedThrough}: end it then or later`] });
      }
    } else {
      assertAfterLock(next.effectiveFrom, lockedThrough, "effectiveFrom");
    }
    const [row] = await tx
      .update(employeePayItems)
      .set({
        section: next.section,
        name: next.name.trim(),
        calc: next.calc,
        value: valueOf(next.calc, next.value, currency),
        prorate: next.prorate,
        taxable: next.taxable,
        accountId: await requirePayLineAccount(next.section, next.accountId),
        effectiveFrom: next.effectiveFrom,
        effectiveTo: next.effectiveTo,
      })
      .where(and(eq(employeePayItems._id, before._id), eq(employeePayItems.employeeId, employee._id)))
      .returning({ _id: employeePayItems._id });
    if (!row) throw new ConflictError("This line was removed meanwhile");
  });
  const ended = !before.effectiveTo && next.effectiveTo;
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: ended
        ? `employee_pay: line "${next.name.trim()}" of ${who(employee)} ends on ${next.effectiveTo}`
        : `employee_pay: line "${next.name.trim()}" of ${who(employee)} changed, from ${next.effectiveFrom}`,
      before: { line: before.name, section: before.section, calc: before.calc, from: before.effectiveFrom, to: before.effectiveTo ?? null },
      after: { line: next.name.trim(), section: next.section, calc: next.calc, from: next.effectiveFrom, to: next.effectiveTo },
    },
  });
  return getEmployeePay(employee._id, actor);
}

/** Removes a line no pay run has paid yet; one already paid is ended instead. */
export async function deletePayItem(employeeId: string, itemId: string, actor: AccountingActor): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const before = await loadItem(employee, itemId);
  await withTransaction("hr.pay.item.delete", async (tx) => {
    const lockedThrough = await payLockedThrough(employee._id, tx);
    if (lockedThrough && before.effectiveFrom <= lockedThrough) {
      throw new ConflictError(`A pay run already paid this line through ${lockedThrough}: end it instead`);
    }
    await tx.delete(employeePayItems).where(and(eq(employeePayItems._id, before._id), eq(employeePayItems.employeeId, employee._id)));
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: `employee_pay: line "${before.name}" of ${who(employee)} removed`,
      before: { line: before.name, section: before.section, from: before.effectiveFrom, to: before.effectiveTo ?? null },
    },
  });
  return getEmployeePay(employee._id, actor);
}

// ---------------------------------------------------------------------------
// Bank and tax details
// ---------------------------------------------------------------------------

export async function setPayDetails(employeeId: string, input: Partial<PayDetails>, actor: AccountingActor): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const [before] = await getDb()
    .select({
      bankAccountName: employees.bankAccountName,
      bankName: employees.bankName,
      bankAccountNumber: employees.bankAccountNumber,
      bankRouting: employees.bankRouting,
      taxId: employees.taxId,
    })
    .from(employees)
    .where(eq(employees._id, employee._id));
  const patch: Partial<PayDetails> = {};
  if (input.bankAccountName !== undefined) patch.bankAccountName = text(input.bankAccountName, 120);
  if (input.bankName !== undefined) patch.bankName = text(input.bankName, 120);
  if (input.bankAccountNumber !== undefined) patch.bankAccountNumber = text(input.bankAccountNumber, 60);
  if (input.bankRouting !== undefined) patch.bankRouting = text(input.bankRouting, 60);
  if (input.taxId !== undefined) patch.taxId = text(input.taxId, 60);
  const changed = (Object.keys(patch) as Array<keyof PayDetails>).filter((key) => (patch[key] ?? null) !== (before?.[key] ?? null));
  if (changed.length === 0) return getEmployeePay(employee._id, actor);
  await getDb()
    .update(employees)
    .set({ ...patch, version: sql`${employees.version} + 1` })
    .where(eq(employees._id, employee._id));
  // P34: the numbers only as ••••1234; the names of the bank and the account as they are.
  const shown = (key: keyof PayDetails, value: string | null | undefined) =>
    key === "bankAccountNumber" || key === "bankRouting" || key === "taxId" ? maskNumber(value) : (value ?? null);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: `employee_pay: bank and tax details of ${who(employee)} changed`,
      fields: changed,
      before: Object.fromEntries(changed.map((key) => [key, shown(key, before?.[key])])),
      after: Object.fromEntries(changed.map((key) => [key, shown(key, patch[key])])),
    },
  });
  return getEmployeePay(employee._id, actor);
}

// ---------------------------------------------------------------------------
// Templates applied (lib/hr/pay-templates.ts)
// ---------------------------------------------------------------------------

/**
 * Fills an employee's pay from a template (P23): its rate and its lines from
 * a day on, in one unit. The employee keeps no link to the template, so a
 * template changed later changes nobody's pay.
 */
export async function applyPayStructure(
  employeeId: string,
  structure: { name: string; payType: PayType; amount: number; items: Array<Omit<PayItemInput, "effectiveFrom" | "effectiveTo">> },
  effectiveFrom: string,
  actor: AccountingActor,
): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  // HRM2 §4.11: a template's rate replacing one already set is a pay change too.
  await directRateChange(actor, employee._id);
  const rate: PayRateInput = { effectiveFrom, payType: structure.payType, amount: structure.amount, note: structure.name };
  checkRate(rate, employee);
  const items = structure.items.map((item) => ({ ...item, effectiveFrom, effectiveTo: null }));
  for (const item of items) checkItem(item);
  const { currency } = await accountingContext();
  await withTransaction("hr.pay.template.apply", async (tx) => {
    assertAfterLock(effectiveFrom, await payLockedThrough(employee._id, tx), "effectiveFrom");
    await writeRate(tx, employee, rate, actor, currency);
    await insertItems(tx, employee._id, items, currency);
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeePay",
    resourceId: employee._id,
    resourceName: employee.code,
    changes: {
      summary: `employee_pay: template "${structure.name}" applied to ${who(employee)}, from ${effectiveFrom} (rate and ${items.length} ${items.length === 1 ? "line" : "lines"})`,
      after: { template: structure.name, rateFrom: effectiveFrom, payType: structure.payType, lines: items.length },
    },
  });
  return getEmployeePay(employee._id, actor);
}

// ---------------------------------------------------------------------------
// An approved pay change (lib/hr/pay-changes.ts, HRM2 §4.11, Q21)

/**
 * The rate of an approved pay change, written in the change's transaction:
 * from its own day, or when a pay run already paid that day, from the day
 * after the last paid day (P16: what an approved run paid never changes; the
 * change pays the difference back as arrears). A rate already set after that
 * day would undo it, so it is refused (409 `PAY_CHANGE_LATER_RATE`). The
 * approval checked the permission (`hr.approve_pay_change`); the activity
 * log row is the change's.
 */
export async function writeApprovedRate(
  tx: Tx,
  employee: PayEmployee,
  input: { effectiveFrom: string; payType: PayType; amount: number; overtimeHourlyRate: number | null; note: string | null },
  actor: Pick<AccountingActor, "userId" | "name">,
  currency: string,
): Promise<{ rateId: string; from: string; lockedThrough: string | null }> {
  const lockedThrough = await payLockedThrough(employee._id, tx);
  const from = lockedThrough && input.effectiveFrom <= lockedThrough ? editableFrom(lockedThrough)! : input.effectiveFrom;
  const [later] = await tx
    .select({ effectiveFrom: employeePayRates.effectiveFrom })
    .from(employeePayRates)
    .where(and(eq(employeePayRates.employeeId, employee._id), sql`${employeePayRates.effectiveFrom} > ${from}`))
    .orderBy(asc(employeePayRates.effectiveFrom))
    .limit(1);
  if (later) throw new ApiError(`A rate from ${later.effectiveFrom} is already set after ${from}: change that one instead`, 409, "PAY_CHANGE_LATER_RATE");
  await writeRate(tx, employee, { ...input, effectiveFrom: from }, actor, currency);
  const [row] = await tx
    .select({ _id: employeePayRates._id })
    .from(employeePayRates)
    .where(and(eq(employeePayRates.employeeId, employee._id), eq(employeePayRates.effectiveFrom, from)))
    .limit(1);
  return { rateId: row!._id, from, lockedThrough };
}
