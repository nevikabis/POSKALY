import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { actorValues, dayBetween } from "@/lib/accounting/books-db";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { getClosedThrough } from "@/lib/accounting/journal";
import { moneyAccountOptions, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { accountLabels, isDuplicateKey, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { postPayRunSafely } from "@/lib/accounting/post-events";
import { notifyPayRunApproved, notifyPayRunReturned } from "@/lib/hr/approval-notices";
import {
  announceApprovalStarted,
  approvalsOnFor,
  approvalStateFor,
  assertNotOwnLine,
  closeOpenApprovals,
  decideApproval,
  pendingStepOf,
  startApproval,
  type ApprovalState,
  type MarkSteps,
} from "@/lib/hr/approvals";
import { HrFeatureOffError } from "@/lib/hr/hr-switch";
import { businessDay, dayEnd, isDay } from "@/lib/dates/business-time";
import { bonusSeedOf, workOutBonusDraft, type BonusSeedLine } from "@/lib/hr/bonus-draft";
import { bonusPeriodOf, bulkLineAmount, draftBasicOf, type BulkLineBasis } from "@/lib/hr/bonus-rules";
import { commissionFor } from "@/lib/hr/commission";
import { holidaysBetween } from "@/lib/hr/holidays";
import { notifyPayslipReady } from "@/lib/hr/hr-notices";
import { daysBetween } from "@/lib/hr/hr-time";
import {
  PAY_FREQUENCIES,
  PAY_RUN_KINDS,
  PAY_RUN_STATUSES,
  type PayFrequency,
  type PayItemSection,
  type PayRunItemKind,
  type PayRunKind,
  type PayRunLineStatus,
  type PayRunStatus,
  type PayRunWarning,
  type PayType,
} from "@/lib/hr/hr-values";
import { labourPeopleOf, payLineLabourWarnings } from "@/lib/hr/labour-checks";
import { labourRulesOn } from "@/lib/hr/labour-rules";
import { isLeaveDay } from "@/lib/hr/leave-rules";
import { employeeInScope } from "@/lib/hr/pay-access";
import { defaultSalaryExpenseAccountId } from "@/lib/hr/pay-accounts";
import {
  calculatePay,
  MANUAL_ITEM_KINDS,
  payInclusion,
  payPeriodOf,
  periodKeyOf,
  type PayCalcAdvance,
  type PayCalcManual,
  type PayLeaveDay,
  type PayPeriod,
  type PayPeriodSettings,
} from "@/lib/hr/pay-calc";
import { payRunRecordById, type PayRunLineRecord, type PayRunRecord } from "@/lib/hr/pay-run-records";
import * as gratuityStep from "@/lib/hr/pay-steps/gratuity";
import * as lateStep from "@/lib/hr/pay-steps/late";
import * as pfStep from "@/lib/hr/pay-steps/pf";
import * as taxStep from "@/lib/hr/pay-steps/tax";
import type { PayStepLoadContext } from "@/lib/hr/pay-steps/types";
import * as variableStep from "@/lib/hr/pay-steps/variable";
import { payableMinutesFor } from "@/lib/hr/payable-time";
import { reverseStatutoryLedgers, writeStatutoryLedgers } from "@/lib/hr/statutory";
import { emailPayslipsSafely } from "@/lib/hr/payslip";
import { applyVariablePayEntries, releaseVariablePayEntries } from "@/lib/hr/variable-pay";
import { markClaimsPaidByRun, reopenClaimsOfVoidedRun } from "@/lib/hr/expense-claims";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  employeeAdvanceRecoveries,
  employeeAdvances,
  employeeOneOffItems,
  employeePayItems,
  employeePayRates,
  employees,
  hrDepartments,
  hrLeaveLedger,
  hrLeaveRequests,
  hrLeaveTypes,
  hrTimeEntries,
  locations,
  payRunItems,
  payRunLines,
  payRuns,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { postLeaveEntries } from "@/lib/hr/leave-ledger";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Pay runs (docs/HRM_PLAN.md P24–P26, §4.7): one frequency, one period, every
 * branch or one.
 *
 *   draft      worked out from the facts (lib/hr/pay-calc.ts), worked out
 *              again at will; lines typed into it stay
 *   approved   one journal per home branch (`pay_run:<id>:<branch>`, dated the
 *              period's last day): Dr pay's expense accounts / Cr Employee
 *              advances, Payroll deductions payable, Salaries payable. The
 *              hours it paid are locked (P16), its advances taken back, its
 *              one-off lines applied
 *   part_paid, paid   by its payments (lib/hr/pay-run-payments.ts)
 *   void       only with no payment standing: the journals reversed, and
 *              everything approving did undone
 *
 * Nobody is on two active runs of one period (`pay_run_lines.period_key`).
 * A period whose last day is in a closed month is never approved.
 *
 * Who: `hr.view_pay` sees pay runs, `hr.run_payroll` makes, approves and
 * pays them; voiding an approved one also needs `accounting.reverse`.
 * Someone bound to some branches sees and runs only their branches' runs; a
 * run for every branch is for those bound to none. The activity log never
 * carries an amount (P34).
 */

const VIEW_PERMISSION = "hr.view_pay";
const RUN_PERMISSION = "hr.run_payroll";
const REVERSE_PERMISSION = "accounting.reverse";
const LIST_LIMIT = 200;

/** A run that has posted its journals: approved, and paid in part or in full. */
export const POSTED_RUN_STATUSES = ["approved", "part_paid", "paid"] as const satisfies readonly PayRunStatus[];

/** Who reads a run; HRM2's review needs their login too, to say whether they may decide it. */
type Viewer = Pick<AccountingViewer, "permissions" | "scope"> & Partial<Pick<AccountingViewer, "userId" | "name">>;

const can = (viewer: Pick<AccountingViewer, "permissions">, key: string) => hasPermission(viewer.permissions, key);
export const canRunPayroll = (viewer: Pick<AccountingViewer, "permissions">) => can(viewer, RUN_PERMISSION);
export const canReversePayroll = (viewer: Pick<AccountingViewer, "permissions">) => canRunPayroll(viewer) && can(viewer, REVERSE_PERMISSION);

export function assertCanViewPay(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!can(viewer, VIEW_PERMISSION)) throw new AuthorizationError("You cannot see pay runs");
}

export function assertCanRunPayroll(actor: Pick<AccountingViewer, "permissions">): void {
  if (!canRunPayroll(actor)) throw new AuthorizationError("You cannot run payroll");
}

/** A day after the last closed period (owner-loans' rule; that helper is private there). */
export async function assertOpenPayDay(day: string, field: string, timezone: string): Promise<void> {
  const closed = await getClosedThrough({ fresh: true });
  if (closed && dayEnd(day, timezone).getTime() <= closed.getTime()) {
    throw new ValidationError({ [field]: [`The books are closed through ${businessDay(closed, timezone)}: choose a later date`] });
  }
}

export function actorColumns<P extends string>(prefix: P, actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { [`${prefix}UserId`]: userId, [`${prefix}Name`]: name } as Record<`${P}UserId` | `${P}Name`, string | null>;
}

export function reasonOf(input: { reason?: unknown }): string {
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  return reason;
}

/** The runs a viewer may see: every one when bound to no branch, else their branches' (never a run for every branch). */
export function payRunInScope(scope: LocationScope): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.filter(isValidId);
  return ids.length ? and(isNotNull(payRuns.locationId), inArray(payRuns.locationId, ids)) : sql`false`;
}

const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

// ---------------------------------------------------------------------------
// Views

export interface PayRunSummary {
  id: string;
  number: string;
  /** HRM2 (E2): a monthly run or a festival bonus run, and a bonus run's title. */
  kind: PayRunKind;
  title: string | null;
  frequency: PayFrequency;
  periodStart: string;
  periodEnd: string;
  payDay: string;
  location: { id: string; name: string } | null;
  status: PayRunStatus;
  gross: number;
  deductions: number;
  net: number;
  employerCost: number;
  paid: number;
  people: number;
  warnings: number;
  approvedAt: string | null;
  approvedBy: string | null;
  createdAt: string;
}

export interface PayRunItemView {
  id: string;
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  quantity: number | null;
  rate: number | null;
  amount: number;
  account: AccountLabel | null;
  source: "auto" | "manual";
}

export interface PayRunLineView {
  id: string;
  employee: { id: string; code: string; name: string };
  jobTitle: string | null;
  departmentName: string | null;
  location: { id: string; name: string };
  payType: PayType;
  baseAmount: number;
  daysInPeriod: number;
  daysPaid: number;
  workedMinutes: number;
  overtimeMinutes: number;
  holidayMinutes: number;
  unpaidLeaveDays: number;
  absentDays: number;
  gross: number;
  deductions: number;
  net: number;
  employerCost: number;
  paid: number;
  /** What is still to pay (net less paid). */
  due: number;
  status: PayRunLineStatus;
  warnings: PayRunWarning[];
  items: PayRunItemView[];
  payslipSentAt: string | null;
  /** The bank details kept at approval are there (the bank file needs them). */
  hasBank: boolean;
}

export interface PayRunPaymentView {
  id: string;
  seq: number;
  lineId: string;
  employeeName: string;
  day: string;
  amount: number;
  account: AccountLabel;
  reference: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  by: string | null;
  can: { reverse: boolean };
}

export interface PayRunView extends PayRunSummary {
  version: number;
  currency: string;
  lines: PayRunLineView[];
  payments: PayRunPaymentView[];
  /** Run-wide warnings (no rate, already paid this period) and every line's, in order. */
  allWarnings: Array<PayRunWarning & { name?: string }>;
  createdBy: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
  /** HRM2 (Q8): sent for review, by whom, and the lone Owner's reason for approving their own run (Q9). */
  submittedAt: string | null;
  submittedBy: string | null;
  selfApprovedReason: string | null;
  /** Where its review stands for the viewer while it is in review; null otherwise. */
  review: ApprovalState | null;
  can: {
    recalculate: boolean;
    edit: boolean;
    approve: boolean;
    pay: boolean;
    void: boolean;
    email: boolean;
    export: boolean;
    reversePayments: boolean;
    /** HRM2: send a draft for review (pay runs need a second person). */
    submit: boolean;
    /** HRM2: take a run in review back to draft: its maker withdrawing it, or whoever decides its step sending it back. */
    return: boolean;
  };
}

export interface PayRunList {
  items: PayRunSummary[];
  currency: string;
  canCreate: boolean;
  truncated: boolean;
}

async function locationNames(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id) && isValidId(id)))];
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}

function summaryOf(run: typeof payRuns.$inferSelect, people: number, warnings: number, names: Map<string, string>): PayRunSummary {
  return {
    id: run._id,
    number: run.number,
    kind: run.kind,
    title: run.title ?? null,
    frequency: run.frequency,
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    payDay: run.payDay,
    location: run.locationId ? { id: run.locationId, name: names.get(run.locationId) ?? "" } : null,
    status: run.status,
    gross: run.gross,
    deductions: run.deductions,
    net: run.net,
    employerCost: run.employerCost,
    paid: run.paid,
    people,
    warnings,
    approvedAt: iso(run.approvedAt),
    approvedBy: run.approvedByName ?? null,
    createdAt: run.createdAt.toISOString(),
  };
}

const lineWarnings = (line: Pick<PayRunLineRecord, "warnings">) => (Array.isArray(line.warnings) ? line.warnings : []);

async function viewOf(run: PayRunRecord, viewer: Viewer, currency: string): Promise<PayRunView> {
  const accounts = await accountLabels([...run.lines.flatMap((line) => line.items.map((item) => item.accountId)), ...run.payments.map((payment) => payment.accountId)]);
  const names = await locationNames([run.locationId, ...run.lines.map((line) => line.locationId)]);
  const q = (value: number) => quantizeToCurrency(value, currency);
  const runnable = canRunPayroll(viewer);
  const reversible = canReversePayroll(viewer);
  const posted = (POSTED_RUN_STATUSES as readonly string[]).includes(run.status);
  const standing = run.payments.some((payment) => payment.status === "posted");
  const lines: PayRunLineView[] = run.lines.map((line) => ({
    id: line._id,
    employee: { id: line.employeeId, code: line.employeeCode, name: line.employeeName },
    jobTitle: line.jobTitle ?? null,
    departmentName: line.departmentName ?? null,
    location: { id: line.locationId, name: names.get(line.locationId) ?? "" },
    payType: line.payType,
    baseAmount: line.baseAmount,
    daysInPeriod: line.daysInPeriod,
    daysPaid: line.daysPaid,
    workedMinutes: line.workedMinutes,
    overtimeMinutes: line.overtimeMinutes,
    holidayMinutes: line.holidayMinutes,
    unpaidLeaveDays: line.unpaidLeaveDays,
    absentDays: line.absentDays,
    gross: line.gross,
    deductions: line.deductions,
    net: line.net,
    employerCost: line.employerCost,
    paid: line.paid,
    due: q(line.net - line.paid),
    status: line.status,
    warnings: lineWarnings(line),
    items: line.items.map((item) => ({
      id: item._id,
      section: item.section,
      kind: item.kind,
      name: item.name,
      quantity: item.quantity ?? null,
      rate: item.rate ?? null,
      amount: item.amount,
      account: item.accountId ? labelOf(accounts, item.accountId) : null,
      source: item.source,
    })),
    payslipSentAt: iso(line.payslipSentAt),
    hasBank: Boolean(line.bank?.accountNumber),
  }));
  const nameOf = new Map(run.lines.map((line) => [line._id, line.employeeName]));
  // HRM2 (Q8): while pay runs need a second person a draft is sent for review, and approved from there.
  const reviewOn = approvalsOnFor((await getSettingsLean()).hr, "pay_run");
  const inReview = run.status === "in_review";
  const review = inReview && viewer.userId ? await approvalStateFor("pay_run", run._id, { userId: viewer.userId, name: viewer.name ?? "", scope: viewer.scope, permissions: viewer.permissions }) : null;
  const runWarnings = Array.isArray(run.warnings) ? run.warnings : [];
  const allWarnings = [
    ...runWarnings,
    ...run.lines.flatMap((line) => lineWarnings(line).map((warning) => ({ ...warning, name: line.employeeName }))),
  ];
  return {
    ...summaryOf(run, run.lines.length, allWarnings.length, names),
    version: run.version,
    currency,
    lines,
    payments: [...run.payments]
      .sort((a, b) => b.seq - a.seq)
      .map((payment) => ({
        id: payment._id,
        seq: payment.seq,
        lineId: payment.payRunLineId,
        employeeName: nameOf.get(payment.payRunLineId) ?? "",
        day: payment.day,
        amount: payment.amount,
        account: labelOf(accounts, payment.accountId),
        reference: payment.reference ?? null,
        status: payment.status,
        reversedAt: iso(payment.reversedAt),
        reversedBy: payment.reversedByName ?? null,
        reversalReason: payment.reversalReason ?? null,
        by: payment.byName ?? null,
        can: { reverse: payment.status === "posted" && reversible },
      })),
    allWarnings,
    createdBy: run.createdByName ?? null,
    voidedAt: iso(run.voidedAt),
    voidedBy: run.voidedByName ?? null,
    voidReason: run.voidReason ?? null,
    submittedAt: iso(run.submittedAt),
    submittedBy: run.submittedByName ?? null,
    selfApprovedReason: run.selfApprovedReason ?? null,
    review,
    can: {
      recalculate: run.status === "draft" && runnable,
      edit: run.status === "draft" && runnable,
      // In review with the switch turned off since, it is approved in one step as before (§4.3).
      approve: runnable && run.lines.length > 0 && ((run.status === "draft" && !reviewOn) || (inReview && !reviewOn)),
      pay: (run.status === "approved" || run.status === "part_paid") && runnable && lines.some((line) => line.due > 0),
      void: run.status !== "void" && !inReview && !standing && (run.status === "draft" ? runnable : reversible),
      email: posted && runnable,
      export: posted && runnable,
      reversePayments: reversible,
      submit: run.status === "draft" && reviewOn && runnable && run.lines.length > 0,
      return: inReview && (runnable || Boolean(review?.canDecide)),
    },
  };
}

/** The run when the viewer may see it; 404 otherwise (another branch's reads as not there). */
export async function loadPayRun(id: string, viewer: Viewer, timezone: string): Promise<PayRunRecord> {
  const record = await payRunRecordById(id, timezone);
  if (!record || (viewer.scope.locationIds !== null && (!record.locationId || !viewer.scope.locationIds.includes(record.locationId)))) {
    throw new NotFoundError("Pay run");
  }
  return record;
}

export interface PayRunListQuery {
  status?: PayRunStatus | "all";
  kind?: PayRunKind | "all";
  from?: string;
  to?: string;
  search?: string;
}

export async function listPayRuns(query: PayRunListQuery, viewer: AccountingViewer): Promise<PayRunList> {
  assertCanViewPay(viewer);
  const { currency } = await accountingContext();
  const conditions: Array<SQL | undefined> = [payRunInScope(viewer.scope), dayBetween(payRuns.periodEnd, query.from, query.to)];
  if (query.status && query.status !== "all" && (PAY_RUN_STATUSES as readonly string[]).includes(query.status)) conditions.push(eq(payRuns.status, query.status));
  if (query.kind && query.kind !== "all" && (PAY_RUN_KINDS as readonly string[]).includes(query.kind)) conditions.push(eq(payRuns.kind, query.kind));
  const search = query.search?.trim();
  if (search) conditions.push(sql`${payRuns.number} ilike ${`%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`}`);
  const rows = await getDb()
    .select({
      run: payRuns,
      people: sql<number>`(select count(*)::int from ${payRunLines} where ${payRunLines.payRunId} = ${payRuns._id})`,
      lineWarnings: sql<number>`(select coalesce(sum(jsonb_array_length(${payRunLines.warnings})), 0)::int from ${payRunLines} where ${payRunLines.payRunId} = ${payRuns._id})`,
    })
    .from(payRuns)
    .where(and(...conditions))
    .orderBy(desc(payRuns.periodEnd), desc(payRuns.createdAt), desc(payRuns._id))
    .limit(LIST_LIMIT + 1);
  const names = await locationNames(rows.map((row) => row.run.locationId));
  return {
    items: rows
      .slice(0, LIST_LIMIT)
      .map((row) => summaryOf(row.run, Number(row.people), Number(row.lineWarnings) + (Array.isArray(row.run.warnings) ? row.run.warnings.length : 0), names)),
    currency,
    canCreate: canRunPayroll(viewer),
    truncated: rows.length > LIST_LIMIT,
  };
}

export async function getPayRun(id: string, viewer: AccountingViewer): Promise<PayRunView> {
  assertCanViewPay(viewer);
  const { currency, timezone } = await accountingContext();
  return viewOf(await loadPayRun(id, viewer, timezone), viewer, currency);
}

// ---------------------------------------------------------------------------
// The form: the frequencies, their current periods, the branches

export interface PayRunFormOptions {
  frequencies: Array<{ frequency: PayFrequency; period: PayPeriod | null; people: number }>;
  /** Settings → HR → Pay: where periods start, so the form shows the period a chosen day falls in. */
  periodSettings: PayPeriodSettings;
  /** The branches the person may run pay for; `wholeBusiness` adds "every branch". */
  branches: Array<{ id: string; name: string }>;
  wholeBusiness: boolean;
  today: string;
  closedThrough: string | null;
  currency: string;
  moneyAccounts: MoneyAccountOption[];
  /** Whether the person may take a cash account below zero (`accounting.journal`). */
  canOverdraw: boolean;
}

export async function payRunFormOptions(viewer: AccountingViewer, now = new Date()): Promise<PayRunFormOptions> {
  assertCanViewPay(viewer);
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  const hr = normalizeHrSettings(settings.hr);
  const today = businessDay(now, timezone);
  const [branches, closedThrough, moneyAccounts, counts] = await Promise.all([
    visibleBranches(viewer.scope),
    getClosedThrough(),
    moneyAccountOptions({ scope: viewer.scope }),
    getDb()
      .select({ frequency: employees.payFrequency, people: sql<number>`count(*)::int` })
      .from(employees)
      .where(eq(employees.status, "active"))
      .groupBy(employees.payFrequency),
  ]);
  const peopleOf = new Map(counts.map((row) => [row.frequency, Number(row.people)]));
  return {
    frequencies: PAY_FREQUENCIES.map((frequency) => ({ frequency, period: payPeriodOf(frequency, today, hr), people: peopleOf.get(frequency) ?? 0 })),
    periodSettings: { monthlyPeriodStartDay: hr.monthlyPeriodStartDay, weeklyPeriodStart: hr.weeklyPeriodStart },
    branches: branches.map((branch) => ({ id: branch._id, name: branch.name })),
    wholeBusiness: viewer.scope.locationIds === null,
    today,
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
    currency,
    moneyAccounts,
    canOverdraw: can(viewer, "accounting.journal"),
  };
}

// ---------------------------------------------------------------------------
// Working a draft out

interface DraftLine {
  employeeId: string;
  periodKey: string;
  employeeName: string;
  employeeCode: string;
  jobTitle: string | null;
  departmentName: string | null;
  locationId: string;
  result: ReturnType<typeof calculatePay>;
}

/** The days of approved leave someone takes in a period, whole or half working days, with whether they are paid. */
function leaveDaysOf(
  requests: ReadonlyArray<{ fromDay: string; toDay: string; startsHalf: boolean; endsHalf: boolean; paid: boolean }>,
  period: PayPeriod,
  workDays: readonly number[],
  holidays: ReadonlySet<string>,
): PayLeaveDay[] {
  const days: PayLeaveDay[] = [];
  for (const request of requests) {
    const from = request.fromDay > period.from ? request.fromDay : period.from;
    const to = request.toDay < period.to ? request.toDay : period.to;
    for (const day of daysBetween(from, to)) {
      if (!isLeaveDay(day, workDays, holidays)) continue;
      const single = request.fromDay === request.toDay;
      const half = single ? request.startsHalf || request.endsHalf : (day === request.fromDay && request.startsHalf) || (day === request.toDay && request.endsHalf);
      days.push({ day, days: half ? 0.5 : 1, paid: request.paid });
    }
  }
  return days;
}

/** Works out every line of a draft from today's facts; the lines typed into it are kept. */
async function workOutDraft(
  run: Pick<PayRunRecord, "_id" | "kind" | "frequency" | "periodStart" | "periodEnd" | "locationId" | "lines">,
  hr: HrSettings,
  currency: string,
  timezone: string,
) {
  const db = getDb();
  const period = { from: run.periodStart, to: run.periodEnd };
  const periodKey = periodKeyOf(run.frequency, period);
  const people = await db
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      userId: employees.userId,
      jobTitle: employees.jobTitle,
      departmentName: hrDepartments.name,
      homeLocationId: employees.homeLocationId,
      status: employees.status,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      payFrequency: employees.payFrequency,
      workDays: employees.workDays,
      overtimeEligible: employees.overtimeEligible,
    })
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .where(
      and(
        eq(employees.payFrequency, run.frequency),
        lte(employees.hireDate, run.periodEnd),
        or(eq(employees.status, "active"), gte(employees.endDate, run.periodStart)),
        run.locationId ? eq(employees.homeLocationId, run.locationId) : undefined,
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code));
  const ids = people.map((person) => person._id);
  const warnings: PayRunWarning[] = [];
  if (ids.length === 0) return { lines: [] as DraftLine[], warnings };

  const [rates, items, oneOffs, advances, taken, leaveRows, holidays] = await Promise.all([
    db.select().from(employeePayRates).where(inArray(employeePayRates.employeeId, ids)),
    db.select().from(employeePayItems).where(inArray(employeePayItems.employeeId, ids)).orderBy(asc(employeePayItems.position), asc(employeePayItems._id)),
    db
      .select()
      .from(employeeOneOffItems)
      .where(and(inArray(employeeOneOffItems.employeeId, ids), eq(employeeOneOffItems.status, "pending")))
      .orderBy(asc(employeeOneOffItems.createdAt), asc(employeeOneOffItems._id)),
    db
      .select()
      .from(employeeAdvances)
      .where(and(inArray(employeeAdvances.employeeId, ids), eq(employeeAdvances.status, "open"), ne(employeeAdvances.recovery, "manual")))
      .orderBy(asc(employeeAdvances.day), asc(employeeAdvances._id)),
    // Someone already on another active run of this period is not paid twice (P24).
    db
      .select({ employeeId: payRunLines.employeeId, number: payRuns.number })
      .from(payRunLines)
      .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
      .where(and(inArray(payRunLines.employeeId, ids), eq(payRunLines.periodKey, periodKey), eq(payRunLines.active, true), ne(payRunLines.payRunId, run._id))),
    db
      .select({
        employeeId: hrLeaveRequests.employeeId,
        fromDay: hrLeaveRequests.fromDay,
        toDay: hrLeaveRequests.toDay,
        startsHalf: hrLeaveRequests.startsHalf,
        endsHalf: hrLeaveRequests.endsHalf,
        paid: hrLeaveTypes.paid,
      })
      .from(hrLeaveRequests)
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(and(inArray(hrLeaveRequests.employeeId, ids), eq(hrLeaveRequests.status, "approved"), lte(hrLeaveRequests.fromDay, run.periodEnd), gte(hrLeaveRequests.toDay, run.periodStart))),
    holidaysBetween(db, run.periodStart, run.periodEnd),
  ]);
  const group = <T extends { employeeId: string }>(rows: readonly T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.employeeId, [...(map.get(row.employeeId) ?? []), row]);
    return map;
  };
  const ratesOf = group(rates);
  const itemsOf = group(items);
  const oneOffsOf = group(oneOffs);
  const advancesOf = group(advances);
  const leaveOf = group(leaveRows);
  const takenBy = new Map(taken.map((row) => [row.employeeId, row.number]));

  const included = people.filter((person) => {
    if (takenBy.has(person._id)) {
      warnings.push({ kind: "already_paid", employeeId: person._id, params: { name: person.name, code: person.code, number: takenBy.get(person._id)! } });
      return false;
    }
    const inclusion = payInclusion(person, ratesOf.get(person._id) ?? [], { frequency: run.frequency, period });
    if (inclusion === "no_rate") warnings.push({ kind: "no_rate", employeeId: person._id, params: { name: person.name, code: person.code } });
    return inclusion === "in";
  });
  if (included.length === 0) return { lines: [] as DraftLine[], warnings };
  const includedIds = included.map((person) => person._id);

  const overtimeOn = hr.overtime.dailyAfterHours !== null || hr.overtime.weeklyAfterHours !== null;
  const [time, commission, defaultExpenseAccountId] = await Promise.all([
    payableMinutesFor({ employeeIds: includedIds, from: run.periodStart, to: run.periodEnd, settings: hr }),
    (async () => {
      const userIds = included.map((person) => person.userId).filter((id): id is string => Boolean(id));
      if (userIds.length === 0) return new Map<string, { commission: number; bonus: number }>();
      const found = await commissionFor({ userIds, period, timezone, currency, weekStartsOn: hr.weekStartsOn });
      return new Map([...found].map(([userId, entry]) => [userId, { commission: entry.commission, bonus: entry.bonus }]));
    })(),
    defaultSalaryExpenseAccountId({ hr }),
  ]);
  if (!defaultExpenseAccountId) warnings.push({ kind: "no_expense_account" });
  // The lines typed into the draft, kept by person.
  const manualOf = new Map<string, PayCalcManual[]>();
  for (const line of run.lines) {
    const manual = line.items
      .filter((item) => item.source === "manual")
      .map((item) => ({ section: item.section, kind: item.kind, name: item.name, amount: item.amount, quantity: item.quantity, rate: item.rate, accountId: item.accountId }));
    if (manual.length) manualOf.set(line.employeeId, manual);
  }

  // P35: the labour-law reminders, read only when a rule is set.
  const labourPeople = await labourPeopleOf(db, labourRulesOn(hr.labourRules) ? includedIds : [], hr);

  // HRM2 (docs/HRM2_PLAN.md §6.2): each pay step reads what it needs for everyone on the run, once.
  const stepContext: PayStepLoadContext = {
    db,
    run: { id: run._id, kind: run.kind, frequency: run.frequency, period, locationId: run.locationId },
    hr,
    currency,
    timezone,
    employeeIds: includedIds,
  };
  const [lateData, variableData, pfData, gratuityData, taxData] = await Promise.all([
    lateStep.load(stepContext),
    variableStep.load(stepContext),
    pfStep.load(stepContext),
    gratuityStep.load(stepContext),
    taxStep.load(stepContext),
  ]);

  const lines: DraftLine[] = included.map((person) => {
    const theirHolidays = holidays.filter((holiday) => holiday.locationId === null || holiday.locationId === person.homeLocationId);
    const holidayDays = new Set(theirHolidays.map((holiday) => holiday.day));
    const leave = leaveDaysOf(leaveOf.get(person._id) ?? [], period, person.workDays, holidayDays);
    const payable = time.get(person._id)!;
    const theirAdvances: PayCalcAdvance[] = (advancesOf.get(person._id) ?? []).map((advance) => ({
      id: advance._id,
      number: advance.number,
      balance: quantizeToCurrency(advance.amount - advance.recovered - advance.writtenOff, currency),
      recovery: advance.recovery,
      perRunAmount: advance.perRunAmount ?? null,
    }));
    const result = calculatePay({
      period,
      currency,
      settings: {
        prorateBy: hr.prorateBy,
        deductAbsence: hr.deductAbsence,
        overtimeOn,
        overtimeMultiplier: hr.overtime.multiplier,
        holidayMultiplier: hr.overtime.holidayMultiplier,
        weeklyHours: hr.weeklyHours,
      },
      employee: { id: person._id, hireDate: person.hireDate, endDate: person.endDate, workDays: person.workDays, overtimeEligible: person.overtimeEligible },
      rates: ratesOf.get(person._id) ?? [],
      items: (itemsOf.get(person._id) ?? []).map((item) => ({
        section: item.section,
        name: item.name,
        calc: item.calc,
        value: item.value,
        prorate: item.prorate,
        effectiveFrom: item.effectiveFrom,
        effectiveTo: item.effectiveTo,
        accountId: item.accountId,
      })),
      time: payable,
      leave,
      holidays: theirHolidays.map((holiday) => ({ day: holiday.day, paid: holiday.paid })),
      commission: person.userId ? (commission.get(person.userId) ?? null) : null,
      oneOffs: (oneOffsOf.get(person._id) ?? []).map((item) => ({ id: item._id, section: item.section, name: item.name, amount: item.amount, accountId: item.accountId, kind: item.kind })),
      manual: manualOf.get(person._id) ?? [],
      advances: theirAdvances,
      defaultExpenseAccountId,
      runKind: run.kind,
      hr,
      steps: {
        late: lateData.get(person._id),
        variable: variableData.get(person._id),
        pf: pfData.get(person._id),
        gratuity: gratuityData.get(person._id),
        tax: taxData.get(person._id),
      },
    });
    const labourPerson = labourPeople.get(person._id);
    if (labourPerson) {
      result.warnings.push(
        ...payLineLabourWarnings({ employeeId: person._id, person: labourPerson, frequency: run.frequency, days: payable.days, result, settings: hr }),
      );
    }
    return {
      employeeId: person._id,
      periodKey,
      employeeName: person.name,
      employeeCode: person.code,
      jobTitle: person.jobTitle ?? null,
      departmentName: person.departmentName ?? null,
      locationId: person.homeLocationId,
      result,
    };
  });
  return { lines, warnings };
}

/** Writes a draft's lines in place of the old ones, if it is still the draft that was read. False when it changed meanwhile. */
async function writeDraft(tx: Tx, run: Pick<PayRunRecord, "_id" | "version">, lines: DraftLine[], warnings: PayRunWarning[], currency: string): Promise<boolean> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const total = (pick: (line: DraftLine) => number) => q(lines.reduce((sum, line) => sum + pick(line), 0));
  const [row] = await tx
    .update(payRuns)
    .set({
      gross: total((line) => line.result.gross),
      deductions: total((line) => line.result.deductions),
      net: total((line) => line.result.net),
      employerCost: total((line) => line.result.employerCost),
      warnings,
      version: sql`${payRuns.version} + 1`,
    })
    .where(and(eq(payRuns._id, run._id), eq(payRuns.status, "draft"), eq(payRuns.version, run.version)))
    .returning({ id: payRuns._id });
  if (!row) return false;
  await tx.delete(payRunLines).where(eq(payRunLines.payRunId, run._id));
  if (lines.length === 0) return true;
  const inserted = await tx
    .insert(payRunLines)
    .values(
      lines.map((line, index) => ({
        payRunId: run._id,
        employeeId: line.employeeId,
        position: index,
        periodKey: line.periodKey,
        employeeName: line.employeeName,
        employeeCode: line.employeeCode,
        jobTitle: line.jobTitle,
        departmentName: line.departmentName,
        locationId: line.locationId,
        payType: line.result.payType,
        baseAmount: line.result.baseAmount,
        daysInPeriod: line.result.daysInPeriod,
        daysPaid: line.result.daysPaid,
        workedMinutes: line.result.workedMinutes,
        overtimeMinutes: line.result.overtimeMinutes,
        holidayMinutes: line.result.holidayMinutes,
        unpaidLeaveDays: line.result.unpaidLeaveDays,
        absentDays: line.result.absentDays,
        gross: line.result.gross,
        deductions: line.result.deductions,
        net: line.result.net,
        employerCost: line.result.employerCost,
        warnings: line.result.warnings,
      })),
    )
    .returning({ _id: payRunLines._id, employeeId: payRunLines.employeeId });
  const lineIdOf = new Map(inserted.map((row) => [row.employeeId, row._id]));
  const items = lines.flatMap((line) =>
    line.result.items.map((item, index) => ({
      payRunLineId: lineIdOf.get(line.employeeId)!,
      section: item.section,
      kind: item.kind,
      name: item.name.slice(0, 120),
      quantity: item.quantity,
      rate: item.rate,
      amount: item.amount,
      accountId: item.accountId,
      advanceId: item.advanceId,
      oneOffId: item.oneOffId,
      source: item.source,
      position: index,
    })),
  );
  if (items.length) await tx.insert(payRunItems).values(items);
  return true;
}

/**
 * Works a draft out again and writes it; a conflict when it changed meanwhile or someone was taken by another run.
 * HRM2 (E2): a bonus run is worked out from its own people and amounts (lib/hr/bonus-draft.ts), `bonus` when it is
 * made, else as its lines keep them.
 */
async function recalculate(run: PayRunRecord, currency: string, timezone: string, bonus?: readonly BonusSeedLine[]): Promise<void> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const { lines, warnings } =
    run.kind === "bonus" ? await workOutBonusDraft(run, hr, currency, timezone, bonus ?? bonusSeedOf(run)) : await workOutDraft(run, hr, currency, timezone);
  try {
    const written = await withTransaction("hr.pay_run.calculate", (tx) => writeDraft(tx, run, lines, warnings, currency));
    if (!written) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  } catch (error) {
    if (isDuplicateKey(error)) throw new ConflictError("Someone on this pay run was put on another pay run of the same period meanwhile: work it out again");
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Making one

export interface CreatePayRunInput {
  frequency: PayFrequency;
  /** Any day of the period. */
  day: string;
  payDay?: string | null;
  /** One branch; none is every branch (only for someone bound to no branch). */
  locationId?: string | null;
  requestKey?: string;
  /**
   * HRM2 (E2, Q15): a festival bonus run, made by lib/hr/bonus.ts from its preview. Its period is its pay day, its
   * people and amounts are `bonus.lines`, and each line's key is `bonus:<number>`.
   */
  kind?: PayRunKind;
  bonus?: { title: string; templateId: string | null; lines: readonly BonusSeedLine[] } | null;
}

const FREQUENCY_WORDS: Record<PayFrequency, string> = { monthly: "monthly", biweekly: "fortnightly", weekly: "weekly" };

export async function createPayRun(input: CreatePayRunInput, actor: AccountingActor): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const kind: PayRunKind = input.kind === "bonus" ? "bonus" : "regular";
  if (kind === "bonus" && !can(actor, "hr.give_bonus")) throw new AuthorizationError("You cannot give bonuses");
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  if (input.requestKey) {
    const [existing] = await getDb().select({ _id: payRuns._id }).from(payRuns).where(eq(payRuns.requestKey, input.requestKey)).limit(1);
    if (existing) return getPayRun(existing._id, actor);
  }
  const hr = normalizeHrSettings(settings.hr);
  if (!(PAY_FREQUENCIES as readonly string[]).includes(input.frequency)) throw new ValidationError({ frequency: ["Choose how often they are paid"] });
  if (!isDay(input.day)) throw new ValidationError({ day: ["Choose a day of the period"] });
  const period = kind === "bonus" ? bonusPeriodOf(input.payDay || input.day) : payPeriodOf(input.frequency, input.day, hr);
  if (!period) throw new ValidationError({ day: ["Set the day weekly pay counts from in Settings → HR → Pay first"] });
  const locationId = input.locationId || null;
  if (locationId) assertLocationAccess(actor.scope, locationId);
  else if (actor.scope.locationIds !== null) throw new ValidationError({ locationId: ["Choose one of your branches"] });
  if (locationId) {
    const [branch] = await getDb().select({ _id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
    if (!branch) throw new ValidationError({ locationId: ["Unknown branch"] });
  }
  const payDay = input.payDay || period.to;
  if (!isDay(payDay) || payDay < period.from) throw new ValidationError({ payDay: [`Choose ${period.from} or later`] });
  const number = await nextDocumentNumberFor("payRun", { seedFrom: { column: payRuns.number } });
  let id: string;
  try {
    const [row] = await getDb()
      .insert(payRuns)
      .values({
        number,
        frequency: input.frequency,
        periodStart: period.from,
        periodEnd: period.to,
        payDay,
        locationId,
        kind,
        title: kind === "bonus" ? (input.bonus?.title.trim().slice(0, 120) ?? null) : null,
        bonusTemplateId: kind === "bonus" ? (input.bonus?.templateId ?? null) : null,
        ...actorColumns("createdBy", actor),
        requestKey: input.requestKey ?? null,
      })
      .returning({ _id: payRuns._id });
    id = row!._id;
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const [winner] = await getDb().select({ _id: payRuns._id }).from(payRuns).where(eq(payRuns.requestKey, input.requestKey)).limit(1);
      if (winner) return getPayRun(winner._id, actor);
    }
    throw error;
  }
  await recalculate((await payRunRecordById(id, timezone))!, currency, timezone, kind === "bonus" ? (input.bonus?.lines ?? []) : undefined);
  const saved = await loadPayRun(id, actor, timezone);
  const branch = locationId ? (await locationNames([locationId])).get(locationId) : null;
  const people = `${saved.lines.length} ${saved.lines.length === 1 ? "person" : "people"}`;
  await audit(actor.audit, {
    action: "CREATE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes:
      kind === "bonus"
        ? {
            summary: `Started bonus pay run ${saved.number} "${saved.title ?? ""}" paid on ${payDay}${branch ? ` at ${branch}` : ""}, ${people}`,
            after: { kind, payDay, people: saved.lines.length },
          }
        : {
            summary: `Started ${FREQUENCY_WORDS[input.frequency]} pay run ${saved.number} for ${period.from} to ${period.to}${branch ? ` at ${branch}` : ""}, ${people}`,
            after: { frequency: input.frequency, periodStart: period.from, periodEnd: period.to, payDay, people: saved.lines.length },
          },
  });
  return viewOf(saved, actor, currency);
}

async function loadDraft(id: string, actor: AccountingActor, timezone: string, version?: number): Promise<PayRunRecord> {
  const run = await loadPayRun(id, actor, timezone);
  if (run.status !== "draft") throw new ConflictError("Only a draft pay run can be changed");
  if (version !== undefined && version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  return run;
}

export async function recalculatePayRun(id: string, input: { version?: number }, actor: AccountingActor): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const { currency, timezone } = await accountingContext();
  const run = await loadDraft(id, actor, timezone, input.version);
  await recalculate(run, currency, timezone);
  return viewOf(await loadPayRun(id, actor, timezone), actor, currency);
}

// ---------------------------------------------------------------------------
// Lines typed into a draft

export interface PayRunItemInput {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  amount: number;
  quantity?: number | null;
}

export async function addPayRunItem(id: string, lineId: string, input: PayRunItemInput, actor: AccountingActor): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const { currency, timezone } = await accountingContext();
  const run = await loadDraft(id, actor, timezone);
  const line = run.lines.find((entry) => entry._id === lineId);
  if (!line) throw new NotFoundError("Pay run line");
  await assertNotOwnLine(actor, [line.employeeId], normalizeHrSettings((await getSettingsLean()).hr));
  // HRM2 (W1-B): a late or early deduction the draft offered (lib/hr/pay-steps/late.ts) is typed in too.
  if (!(MANUAL_ITEM_KINDS[input.section] ?? []).includes(input.kind) && !lateStep.isLateLine(input.section, input.kind)) throw new ValidationError({ kind: ["Choose what kind of line it is"] });
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new ValidationError({ name: ["Name the line"] });
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!Number.isFinite(amount) || amount === 0) throw new ValidationError({ amount: ["Enter an amount"] });
  // An absence, a late or an early day is taken off (P26, HRM2 §4.4); anything else is as typed (a correction may be below zero).
  const signed = input.kind === "absence" || lateStep.isLateLine(input.section, input.kind) ? -Math.abs(amount) : amount;
  await getDb()
    .insert(payRunItems)
    .values({
      payRunLineId: line._id,
      section: input.section,
      kind: input.kind,
      name,
      quantity: input.quantity ?? null,
      amount: signed,
      source: "manual",
      position: line.items.length,
    });
  await recalculate(await loadDraft(id, actor, timezone), currency, timezone);
  const saved = await loadPayRun(id, actor, timezone);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Added the line "${name}" to ${line.employeeName}'s pay on ${saved.number}`, after: { employee: line.employeeCode, section: input.section, kind: input.kind } },
  });
  return viewOf(saved, actor, currency);
}

export async function removePayRunItem(id: string, lineId: string, itemId: string, actor: AccountingActor): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const { currency, timezone } = await accountingContext();
  const run = await loadDraft(id, actor, timezone);
  const line = run.lines.find((entry) => entry._id === lineId);
  const item = line?.items.find((entry) => entry._id === itemId);
  if (!line || !item) throw new NotFoundError("Pay run line");
  if (item.source !== "manual") throw new ConflictError("A worked-out line is changed where it comes from (the pay, the hours, the leave), not here");
  await assertNotOwnLine(actor, [line.employeeId], normalizeHrSettings((await getSettingsLean()).hr));
  await getDb().delete(payRunItems).where(and(eq(payRunItems._id, item._id), eq(payRunItems.source, "manual")));
  await recalculate(await loadDraft(id, actor, timezone), currency, timezone);
  const saved = await loadPayRun(id, actor, timezone);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Took the line "${item.name}" off ${line.employeeName}'s pay on ${saved.number}`, before: { employee: line.employeeCode, kind: item.kind } },
  });
  return viewOf(saved, actor, currency);
}

/** One line for several people of a draft at once (HRM2 §4.5): the same money each, or a percent of each one's basic pay. */
export interface PayRunItemsInput {
  lineIds: readonly string[];
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  basis: BulkLineBasis;
  /** Money for `fixed`, a percent for `percent_basic`. */
  value: number;
  version?: number;
}

/**
 * "Give a line to the chosen people" on a monthly draft (HRM2 §4.5, `hr.give_bonus`): one request, a typed line on
 * each chosen person's pay (kept when the draft is worked out again), one row in the activity log, no amounts.
 * Someone whose line would come to nothing (a percent of no basic pay) is left out; none at all is refused.
 */
export async function addPayRunItems(id: string, input: PayRunItemsInput, actor: AccountingActor): Promise<PayRunView & { added: number; skipped: number }> {
  assertCanRunPayroll(actor);
  if (!can(actor, "hr.give_bonus")) throw new AuthorizationError("You cannot give a line to several people at once");
  const { currency, timezone } = await accountingContext();
  const run = await loadDraft(id, actor, timezone, input.version);
  if (run.kind !== "regular") throw new ConflictError("A line for several people at once goes on a monthly pay run");
  if (!(MANUAL_ITEM_KINDS[input.section] ?? []).includes(input.kind)) throw new ValidationError({ kind: ["Choose what kind of line it is"] });
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new ValidationError({ name: ["Name the line"] });
  const value = Number(input.value);
  if (!Number.isFinite(value) || value === 0) throw new ValidationError({ value: ["Enter an amount or a percent"] });
  if (input.basis === "percent_basic" && (value < 0 || value > 1000)) throw new ValidationError({ value: ["Enter a percent from 0 to 1000"] });
  const wanted = new Set(input.lineIds);
  const chosen = run.lines.filter((line) => wanted.has(line._id));
  if (wanted.size === 0) throw new ValidationError({ lineIds: ["Choose the people"] });
  if (chosen.length !== wanted.size) throw new NotFoundError("Pay run line");
  const rows = chosen.flatMap((line) => {
    const amount = bulkLineAmount(input.basis, value, draftBasicOf(line.items, currency), currency);
    if (amount === 0) return [];
    return [
      {
        payRunLineId: line._id,
        section: input.section,
        kind: input.kind,
        name,
        rate: input.basis === "percent_basic" ? value : null,
        // An absence is taken off (P26), as on one person's line.
        amount: input.kind === "absence" ? -Math.abs(amount) : amount,
        source: "manual" as const,
        position: line.items.length,
      },
    ];
  });
  if (rows.length === 0) throw new ValidationError({ value: ["Nobody chosen has basic pay on this draft to take a percent of"] });
  await getDb().insert(payRunItems).values(rows);
  await recalculate(await loadDraft(id, actor, timezone), currency, timezone);
  const saved = await loadPayRun(id, actor, timezone);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Added the line "${name}" to ${rows.length} ${rows.length === 1 ? "person's" : "people's"} pay on ${saved.number}`,
      after: { people: rows.length, section: input.section, kind: input.kind, basis: input.basis },
    },
  });
  return { ...(await viewOf(saved, actor, currency)), added: rows.length, skipped: chosen.length - rows.length };
}

// ---------------------------------------------------------------------------
// Approving and voiding

/**
 * Approves a run. HRM2 (Q8): while pay runs need a second person a draft is
 * sent for review first, and a run in review is approved by deciding the
 * step it waits at (lib/hr/approvals.ts); with the switch off a draft is
 * approved in one step as before, and a run left in review since too.
 */
export async function approvePayRun(id: string, input: { version?: number; selfApprovalReason?: string | null }, actor: AccountingActor, now = new Date()): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  const reviewOn = approvalsOnFor(settings.hr, "pay_run");
  const run = await loadPayRun(id, actor, timezone);
  if (run.status === "in_review" && reviewOn) {
    if (input.version !== undefined && input.version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
    const step = await pendingStepOf("pay_run", run._id);
    if (!step) throw new ConflictError("This pay run waits at no approval step: send it back and send it again");
    await decideApproval(step._id, { decision: "approve", selfApprovalReason: input.selfApprovalReason }, actor, now);
    return viewOf(await loadPayRun(id, actor, timezone), actor, currency);
  }
  if (run.status === "draft" && reviewOn) throw new ApiError("Send this pay run for review first: someone else approves it", 409, "PAY_RUN_NEEDS_REVIEW");
  if (run.status !== "draft" && run.status !== "in_review") {
    if ((POSTED_RUN_STATUSES as readonly string[]).includes(run.status)) return viewOf(run, actor, currency);
    throw new ConflictError("This pay run is void");
  }
  return postApproval(run, actor, { version: input.version, now, selfApprovedReason: null, inTx: (tx) => closeOpenApprovals(tx, "pay_run", run._id, "skipped", now).then(() => undefined) }, settings, currency, timezone);
}

/** The last step of a run's review approved (lib/hr/approvals.ts): the run approved and posted, the steps marked in its transaction. */
export async function finishPayRunApproval(id: string, input: { selfApprovedReason: string | null }, actor: AccountingActor, markSteps: MarkSteps, now = new Date()): Promise<PayRunView> {
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  const run = await loadPayRun(id, actor, timezone);
  if (run.status !== "in_review") throw new ApiError("Only a pay run in review is approved here", 409, "PAY_RUN_NOT_IN_REVIEW");
  const view = await postApproval(run, actor, { version: undefined, now, selfApprovedReason: input.selfApprovedReason, inTx: markSteps }, settings, currency, timezone);
  await notifyPayRunApproved({ payRunId: run._id, byUserId: actor.userId, byName: actor.name });
  return view;
}

/** What approving needs before anything is written: someone on it, an open period, every pay line's account. */
async function assertApprovable(run: PayRunRecord, timezone: string): Promise<void> {
  if (run.lines.length === 0) throw new ConflictError("Nobody is on this pay run");
  await assertOpenPayDay(run.periodEnd, "periodEnd", timezone);
  if (run.lines.some((line) => line.items.some((item) => item.section !== "deduction" && item.amount !== 0 && !item.accountId))) {
    throw new ValidationError({ salaryExpenseAccountId: ["Choose the account pay is booked to in Settings → HR → Pay, then work the pay run out again"] });
  }
}

/** Approves a draft, or a run in review, and posts it; `inTx` runs in its transaction (the approval steps). */
async function postApproval(
  run: PayRunRecord,
  actor: AccountingActor,
  options: { version: number | undefined; now: Date; selfApprovedReason: string | null; inTx: MarkSteps },
  settings: Awaited<ReturnType<typeof getSettingsLean>>,
  currency: string,
  timezone: string,
): Promise<PayRunView> {
  const { now } = options;
  const from = run.status;
  if (options.version !== undefined && options.version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  await assertApprovable(run, timezone);
  const employeeIds = run.lines.map((line) => line.employeeId);
  const banks = await getDb()
    .select({ _id: employees._id, accountName: employees.bankAccountName, bankName: employees.bankName, accountNumber: employees.bankAccountNumber, routing: employees.bankRouting })
    .from(employees)
    .where(inArray(employees._id, employeeIds));
  const bankOf = new Map(banks.map((bank) => [bank._id, bank]));
  const recoveries = run.lines.flatMap((line) => line.items.filter((item) => item.advanceId).map((item) => ({ item, line })));
  const oneOffIds = run.lines.flatMap((line) => line.items.filter((item) => item.oneOffId).map((item) => ({ oneOffId: item.oneOffId!, itemId: item._id })));

  await withTransaction("hr.pay_run.approve", async (tx) => {
    const [row] = await tx
      .update(payRuns)
      .set({
        status: "approved",
        approvedAt: now,
        ...actorColumns("approvedBy", actor),
        ...(options.selfApprovedReason ? { selfApprovedReason: options.selfApprovedReason } : {}),
        version: sql`${payRuns.version} + 1`,
      })
      .where(and(eq(payRuns._id, run._id), eq(payRuns.status, from), eq(payRuns.version, run.version)))
      .returning({ id: payRuns._id });
    if (!row) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
    await options.inTx(tx);
    // The bank details as they are now: the bank file is made from these (P30).
    for (const line of run.lines) {
      const bank = bankOf.get(line.employeeId);
      const snapshot = bank && (bank.accountNumber || bank.bankName) ? { accountName: bank.accountName ?? undefined, bankName: bank.bankName ?? undefined, accountNumber: bank.accountNumber ?? undefined, routing: bank.routing ?? undefined } : null;
      await tx.update(payRunLines).set({ bank: snapshot }).where(eq(payRunLines._id, line._id));
    }
    // P16: the hours it paid are locked; a later fix is a line on a later run. A bonus run pays no hours (HRM2 Q14).
    if (run.kind === "regular") await tx
      .update(hrTimeEntries)
      .set({ payRunId: run._id, version: sql`${hrTimeEntries.version} + 1` })
      .where(
        and(
          inArray(hrTimeEntries.employeeId, employeeIds),
          gte(hrTimeEntries.day, run.periodStart),
          lte(hrTimeEntries.day, run.periodEnd),
          eq(hrTimeEntries.status, "closed"),
          eq(hrTimeEntries.unconfirmed, false),
          isNotNull(hrTimeEntries.approvedAt),
          isNull(hrTimeEntries.payRunId),
        ),
      );
    // Each advance taken back: as it was read, never past what is owed.
    for (const { item, line } of recoveries) {
      const amount = item.amount;
      const [advance] = await tx
        .update(employeeAdvances)
        .set({
          recovered: sql`${employeeAdvances.recovered} + ${amount}`,
          repaymentSeq: sql`${employeeAdvances.repaymentSeq} + 1`,
          status: sql`case when ${employeeAdvances.amount} - ${employeeAdvances.recovered} - ${amount} - ${employeeAdvances.writtenOff} > 0.000001 then 'open' when ${employeeAdvances.writtenOff} > 0 then 'written_off' else 'recovered' end`,
        })
        .where(
          and(
            eq(employeeAdvances._id, item.advanceId!),
            eq(employeeAdvances.employeeId, line.employeeId),
            ne(employeeAdvances.status, "reversed"),
            sql`${employeeAdvances.recovered} + ${employeeAdvances.writtenOff} + ${amount} <= ${employeeAdvances.amount} + 0.000001`,
          ),
        )
        .returning({ seq: employeeAdvances.repaymentSeq });
      if (!advance) throw new ConflictError(`An advance on ${line.employeeName}'s pay changed meanwhile: work the pay run out again`);
      await tx.insert(employeeAdvanceRecoveries).values({
        advanceId: item.advanceId!,
        seq: advance.seq,
        source: "pay_run",
        payRunItemId: item._id,
        amount,
        day: run.periodEnd,
        ...actorColumns("by", actor),
      });
    }
    // The one-off lines it paid are applied, once.
    for (const { oneOffId, itemId } of oneOffIds) {
      const [applied] = await tx
        .update(employeeOneOffItems)
        .set({ status: "applied", payRunItemId: itemId })
        .where(and(eq(employeeOneOffItems._id, oneOffId), eq(employeeOneOffItems.status, "pending")))
        .returning({ id: employeeOneOffItems._id });
      if (!applied) throw new ConflictError("A one-off line on this pay run changed meanwhile: work the pay run out again");
    }
    // HRM2 (W1-E): the provident fund's and gratuity's ledger lines.
    await writeStatutoryLedgers(tx, run, actor);
    // HRM2 (W1-B): the variable pay entries it paid are applied, once.
    await applyVariablePayEntries(tx, run, currency);
    // HRM2 (W2-B): the expense claims it paid back are paid.
    await markClaimsPaidByRun(tx, oneOffIds.map((entry) => entry.oneOffId), now);
  });

  // accounting: pay_run (one journal per home branch)
  await postPayRunSafely(run._id);
  await notifyPayslipReady({ payRunId: run._id });
  if (normalizeHrSettings(settings.hr).payslipEmail) await emailPayslipsSafely(run._id);
  const saved = await loadPayRun(run._id, actor, timezone);
  const self = options.selfApprovedReason;
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Approved pay run ${saved.number} (${saved.periodStart} to ${saved.periodEnd}) for ${saved.lines.length} ${saved.lines.length === 1 ? "person" : "people"}${self ? `; made and approved by the same person: ${self}` : ""}`,
      before: { status: from },
      after: { status: "approved", people: saved.lines.length, ...(self ? { selfApproved: true, reason: self } : {}) },
    },
  });
  return viewOf(saved, actor, currency);
}

// ---------------------------------------------------------------------------
// Review (HRM2 Q8): a second person approves

/**
 * A draft sent for review: `in_review`, locked against working out again and
 * lines typed in, its approval steps started (lib/hr/approvals.ts): someone
 * holding `hr.approve_payroll` who did not make it, then the Owner or an
 * Administrator when its net is above the limit (Q10).
 */
export async function submitPayRun(id: string, input: { version?: number }, actor: AccountingActor, now = new Date()): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  if (!approvalsOnFor(settings.hr, "pay_run")) throw new HrFeatureOffError("approvals");
  const run = await loadPayRun(id, actor, timezone);
  if (run.status === "in_review") return viewOf(run, actor, currency);
  if (run.status !== "draft") throw new ConflictError("Only a draft pay run is sent for review");
  if (input.version !== undefined && input.version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  await assertApprovable(run, timezone);
  const hr = normalizeHrSettings(settings.hr);
  const started = await withTransaction("hr.pay_run.submit", async (tx) => {
    const [row] = await tx
      .update(payRuns)
      .set({ status: "in_review", submittedAt: now, ...actorColumns("submittedBy", actor), selfApprovedReason: null, version: sql`${payRuns.version} + 1` })
      .where(and(eq(payRuns._id, run._id), eq(payRuns.status, "draft"), eq(payRuns.version, run.version)))
      .returning({ id: payRuns._id });
    if (!row) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
    return startApproval(tx, { kind: "pay_run", id: run._id, net: run.net }, { hr, requesterUserId: actor.userId, now });
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payRun",
    resourceId: run._id,
    resourceName: run.number,
    changes: { before: { status: "draft" }, after: { status: "in_review", steps: started.steps.length }, summary: `Sent pay run ${run.number} for review` },
  });
  await announceApprovalStarted(actor, started, run.number);
  return viewOf(await loadPayRun(id, actor, timezone), actor, currency);
}

/**
 * A run in review back to draft, with the reason. Whoever may decide the step
 * it waits at sends it back (Q8, through lib/hr/approvals.ts, and its maker
 * hears); someone who runs payroll may withdraw it (the switch off since, or
 * to fix it before anyone looks). Sent again, its steps start from the first.
 */
export async function returnPayRun(id: string, input: { note: string; version?: number }, actor: AccountingActor): Promise<PayRunView> {
  assertCanViewPay(actor);
  const note = reasonOf({ reason: input.note });
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  const run = await loadPayRun(id, actor, timezone);
  if (run.status !== "in_review") throw new ApiError("Only a pay run in review is sent back", 409, "PAY_RUN_NOT_IN_REVIEW");
  if (input.version !== undefined && input.version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  const step = approvalsOnFor(settings.hr, "pay_run") ? await pendingStepOf("pay_run", run._id) : null;
  if (step) {
    const state = await approvalStateFor("pay_run", run._id, actor);
    if (state?.refusal === null) {
      await decideApproval(step._id, { decision: "return", note }, actor);
      return viewOf(await loadPayRun(id, actor, timezone), actor, currency);
    }
  }
  if (!canRunPayroll(actor)) throw new AuthorizationError("This step is someone else's to decide");
  return backToDraft(run, actor, note, "withdrawn", (tx) => closeOpenApprovals(tx, "pay_run", run._id, "cancelled").then(() => undefined), currency, timezone);
}

/** A run's review step sent back (lib/hr/approvals.ts): back to draft, the steps marked in its transaction, its maker told. */
export async function finishPayRunReturn(id: string, input: { note: string }, actor: AccountingActor, markSteps: MarkSteps): Promise<PayRunView> {
  const { currency, timezone } = await accountingContext();
  const run = await loadPayRun(id, actor, timezone);
  if (run.status !== "in_review") throw new ApiError("Only a pay run in review is sent back", 409, "PAY_RUN_NOT_IN_REVIEW");
  const view = await backToDraft(run, actor, input.note, "returned", markSteps, currency, timezone);
  await notifyPayRunReturned({ payRunId: run._id, byUserId: actor.userId, byName: actor.name, note: input.note, round: String(run.version) });
  return view;
}

async function backToDraft(run: PayRunRecord, actor: AccountingActor, note: string, how: "returned" | "withdrawn", inTx: MarkSteps, currency: string, timezone: string): Promise<PayRunView> {
  await withTransaction("hr.pay_run.return", async (tx) => {
    const [row] = await tx
      .update(payRuns)
      .set({ status: "draft", submittedAt: null, submittedByUserId: null, submittedByName: null, version: sql`${payRuns.version} + 1` })
      .where(and(eq(payRuns._id, run._id), eq(payRuns.status, "in_review"), eq(payRuns.version, run.version)))
      .returning({ id: payRuns._id });
    if (!row) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
    await inTx(tx);
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payRun",
    resourceId: run._id,
    resourceName: run.number,
    changes: {
      before: { status: "in_review" },
      after: { status: "draft", reason: note },
      summary: how === "returned" ? `Sent pay run ${run.number} back: ${note}` : `Took pay run ${run.number} back from review: ${note}`,
    },
  });
  return viewOf(await loadPayRun(run._id, actor, timezone), actor, currency);
}

export async function voidPayRun(id: string, input: { reason: string; version?: number }, actor: AccountingActor, now = new Date()): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const reason = reasonOf(input);
  const { currency, timezone } = await accountingContext();
  const run = await loadPayRun(id, actor, timezone);
  if (run.status === "void") return viewOf(run, actor, currency);
  if (run.status === "in_review") throw new ApiError("Take this pay run back from review before voiding it", 409, "PAY_RUN_IN_REVIEW");
  const posted = run.status !== "draft";
  if (posted && !canReversePayroll(actor)) throw new AuthorizationError("You cannot void an approved pay run");
  if (run.payments.some((payment) => payment.status === "posted")) throw new ConflictError("Money was paid on this pay run: reverse its payments first");
  const itemIds = run.lines.flatMap((line) => line.items.map((item) => item._id));

  await withTransaction("hr.pay_run.void", async (tx) => {
    const [row] = await tx
      .update(payRuns)
      .set({ status: "void", voidedAt: now, ...actorColumns("voidedBy", actor), voidReason: reason, version: sql`${payRuns.version} + 1` })
      .where(
        and(
          eq(payRuns._id, run._id),
          eq(payRuns.status, run.status),
          eq(payRuns.version, run.version),
          sql`not exists (select 1 from pay_run_payments p where p.pay_run_id = ${payRuns._id} and p.status = 'posted')`,
        ),
      )
      .returning({ id: payRuns._id });
    if (!row) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
    await tx.update(payRunLines).set({ active: false }).where(eq(payRunLines.payRunId, run._id));
    if (!posted || itemIds.length === 0) return;
    // Everything approving did, undone: the hours unlocked, the one-off lines waiting again.
    await tx.update(hrTimeEntries).set({ payRunId: null, version: sql`${hrTimeEntries.version} + 1` }).where(eq(hrTimeEntries.payRunId, run._id));
    // HRM2 (W2-B): the claims it paid back wait for the next run again (read before the one-offs let go of its lines).
    await reopenClaimsOfVoidedRun(tx, itemIds, now);
    await tx.update(employeeOneOffItems).set({ status: "pending", payRunItemId: null }).where(inArray(employeeOneOffItems.payRunItemId, itemIds));
    await releaseVariablePayEntries(tx, itemIds);
    // The advances it took back are owed again.
    const taken = await tx
      .update(employeeAdvanceRecoveries)
      .set({ status: "reversed", reversedAt: now, ...actorColumns("reversedBy", actor), reversalReason: `Pay run ${run.number} voided: ${reason}`.slice(0, 500) })
      .where(and(inArray(employeeAdvanceRecoveries.payRunItemId, itemIds), eq(employeeAdvanceRecoveries.status, "posted")))
      .returning({ advanceId: employeeAdvanceRecoveries.advanceId, amount: employeeAdvanceRecoveries.amount });
    for (const recovery of taken) {
      await tx
        .update(employeeAdvances)
        .set({
          recovered: sql`${employeeAdvances.recovered} - ${recovery.amount}`,
          repaymentSeq: sql`${employeeAdvances.repaymentSeq} + 1`,
          status: sql`case when ${employeeAdvances.status} = 'reversed' then 'reversed' else 'open' end`,
        })
        .where(eq(employeeAdvances._id, recovery.advanceId));
    }
    // Leave it paid out comes back (the ledger lines that named its payslip lines, mirrored).
    const encashed = await tx
      .select()
      .from(hrLeaveLedger)
      .where(and(inArray(hrLeaveLedger.payRunItemId, itemIds), eq(hrLeaveLedger.kind, "encash")));
    await postLeaveEntries(
      tx,
      encashed.map((entry) => ({
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        leaveYear: entry.leaveYear,
        days: -entry.days,
        kind: "encash" as const,
        entryKey: `encash:void:${entry._id}`,
        payRunItemId: entry.payRunItemId,
        note: `Pay run ${run.number} voided`,
        ...actorColumns("by", actor),
      })),
    );
    // HRM2 (W1-E): the provident fund's and gratuity's ledger lines, mirrored.
    await reverseStatutoryLedgers(tx, run, actor, reason);
  });

  // accounting: pay_run (its journals reversed, dated now)
  if (posted) await postPayRunSafely(run._id);
  const saved = await loadPayRun(id, actor, timezone);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payRun",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: run.status }, after: { status: "void" }, summary: `Voided pay run ${saved.number}: ${reason}` },
  });
  return viewOf(saved, actor, currency);
}

// ---------------------------------------------------------------------------
// One employee's payslips

export interface EmployeePayslipRow {
  runId: string;
  lineId: string;
  number: string;
  /** HRM2: a bonus payslip says so, with the bonus run's title. */
  kind: PayRunKind;
  title: string | null;
  periodStart: string;
  periodEnd: string;
  payDay: string;
  status: PayRunStatus;
  lineStatus: PayRunLineStatus;
  gross: number;
  deductions: number;
  net: number;
  paid: number;
  payslipSentAt: string | null;
}

/** An employee's payslips: their lines on approved runs, newest first (their file's Payslips tab). */
export async function employeePayslips(employeeId: string, viewer: AccountingViewer): Promise<{ items: EmployeePayslipRow[]; currency: string }> {
  assertCanViewPay(viewer);
  const { currency } = await accountingContext();
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const [person] = await getDb().select({ _id: employees._id }).from(employees).where(and(eq(employees._id, employeeId), employeeInScope(viewer.scope))).limit(1);
  if (!person) throw new NotFoundError("Employee");
  const rows = await getDb()
    .select({ line: payRunLines, run: payRuns })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(and(eq(payRunLines.employeeId, employeeId), eq(payRunLines.active, true), inArray(payRuns.status, [...POSTED_RUN_STATUSES])))
    .orderBy(desc(payRuns.periodEnd), desc(payRuns._id));
  return {
    currency,
    items: rows.map(({ line, run }) => ({
      runId: run._id,
      lineId: line._id,
      number: run.number,
      kind: run.kind,
      title: run.title ?? null,
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      payDay: run.payDay,
      status: run.status,
      lineStatus: line.status,
      gross: line.gross,
      deductions: line.deductions,
      net: line.net,
      paid: line.paid,
      payslipSentAt: iso(line.payslipSentAt),
    })),
  };
}
