import "server-only";

import { and, asc, desc, eq, gte, inArray, lte, ne, notInArray, sql, type SQL } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { hasPermission } from "@/lib/access/permissions";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { actorValues } from "@/lib/accounting/books-db";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { businessDay } from "@/lib/dates/business-time";
import { appraisalRoundRaises } from "@/lib/hr/appraisals";
import {
  announceApprovalStarted,
  approvalsOnFor,
  closeOpenApprovals,
  decideApproval,
  pendingStepOf,
  startApproval,
  type ApprovalStarted,
  type MarkSteps,
} from "@/lib/hr/approvals";
import { PAY_CHANGE_APPROVE_PERMISSION } from "@/lib/hr/approvals-rules";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { HrFeatureOffError } from "@/lib/hr/hr-switch";
import { daysBetween, isWorkDay } from "@/lib/hr/hr-time";
import type { PayChangeBasis, PayChangeStatus, PayType } from "@/lib/hr/hr-values";
import { holidaysBetween } from "@/lib/hr/holidays";
import { employeeInScope, loadPayEmployee, type PayEmployee } from "@/lib/hr/pay-access";
import type { PayChangeBatchInput, PayChangeDecisionInput, PayChangeOnConfirmInput, PayChangeProposeInput } from "@/lib/hr/pay-change-schemas";
import {
  arrearsFor,
  arrearsNote,
  batchStatusOf,
  changePercent,
  laterRateFrom,
  payChangeProblem,
  PAY_CHANGE_LIMITS,
  raisedAmount,
  rateWriteDay,
  type Arrears,
  type ArrearsRun,
  type PayChangeProblem,
} from "@/lib/hr/pay-changes-rules";
import { payableMinutesFor } from "@/lib/hr/payable-time";
import { payLockedThrough, writeApprovedRate } from "@/lib/hr/pay-rates";
import { rateOn } from "@/lib/hr/pay-rules";
import { isValidId } from "@/lib/ids";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import { getDb } from "@/lib/pg/client";
import {
  employeeOneOffItems,
  employeePayRates,
  employees,
  hrLeaveRequests,
  hrLeaveTypes,
  hrPayChangeBatches,
  hrPayChanges,
  payRunItems,
  payRunLines,
  payRuns,
  users,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Pay changes (docs/HRM2_PLAN.md §4.11, Q21), while Settings → HR switches
 * them on: a new rate proposed, approved by someone else, then written.
 *
 *   proposePayChange        one person: a new rate or a percent from a day on (the Pay tab, probation's "Confirm")
 *   createPayChangeBatch    many at once: a percent or an amount for a branch, a department or some people, as a
 *                           draft whose lines may be changed, then submitted (`submitPayChangeBatch`)
 *   decidePayChange         approve or refuse: through its approval chain while approvals of pay changes are on
 *                           (lib/hr/approvals.ts, which calls `finishPayChangeApproval`), else in one step
 *   cancelPayChange         a change still waiting, withdrawn
 *
 * Approved, the rate goes in through lib/hr/pay-rates.ts (`writeApprovedRate`,
 * the one writer of rates) and the change is `applied`. When its day falls in
 * a pay run already approved, that run is never changed: the rate is written
 * from the day after the last paid day, and the difference of every approved
 * run since the change's day is one `arrears` one-off the next run pays
 * (./pay-changes-rules.ts `arrearsFor`).
 *
 * Who: `hr.view_pay` sees them, `hr.propose_pay_change` proposes,
 * `hr.approve_pay_change` decides; nobody decides a change they proposed or
 * their own, the Owner included. Someone kept to some branches sees and acts
 * on their branches' people only. The activity log never carries an amount.
 */

const VIEW = "hr.view_pay";
const PROPOSE = "hr.propose_pay_change";
const APPROVE = PAY_CHANGE_APPROVE_PERMISSION;
/** The bell only: a pay change has no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;
const ARREARS_NAME = "Arrears";

type Viewer = Pick<AccountingViewer, "userId" | "name" | "scope" | "permissions">;
type Actor = AccountingActor;
type ChangeRow = typeof hrPayChanges.$inferSelect;

export interface PayChangeView {
  id: string;
  employee: { id: string; code: string; name: string };
  batch: { id: string; name: string } | null;
  payType: PayType;
  fromAmount: number;
  toAmount: number;
  /** The change as a percent of the old rate; null from nothing. */
  percent: number | null;
  effectiveFrom: string;
  reason: string | null;
  status: PayChangeStatus;
  proposedBy: string | null;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Applied: the day the new rate was written from (the day after the last paid day, when it reached back). */
  rateFrom: string | null;
  /** Applied with back pay: the one-off for the next pay run, and whether a run has paid it. */
  arrears: { amount: number; paid: boolean } | null;
  can: { decide: boolean; cancel: boolean };
}

// ---------------------------------------------------------------------------
// Who may

function assertCanView(viewer: Pick<Viewer, "permissions">): void {
  if (!hasPermission(viewer.permissions, VIEW)) throw new AuthorizationError("You cannot see pay");
}

function assertCanPropose(actor: Pick<Viewer, "permissions">): void {
  if (!hasPermission(actor.permissions, PROPOSE)) throw new AuthorizationError("You cannot propose pay changes");
}

async function settingsOn(): Promise<HrSettings> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  if (!hrFeatureOn(hr, "payChanges")) throw new HrFeatureOffError("payChanges");
  return hr;
}

/** A closed appraisal round's suggested raises by person; its scores are the private tier (§4.13). */
async function roundRaisesFor(cycleId: string, hr: HrSettings, actor: Pick<Viewer, "permissions">): Promise<Map<string, { appraisalId: string; percent: number }>> {
  if (!hrFeatureOn(hr, "appraisal")) throw new HrFeatureOffError("appraisal");
  if (!hasPermission(actor.permissions, "hr.view_private")) throw new AuthorizationError("Raises from an appraisal round take the permission to see private HR details");
  const raises = await appraisalRoundRaises(cycleId);
  return new Map(raises.map((raise) => [raise.employeeId, { appraisalId: raise.appraisalId, percent: raise.percent }]));
}

function own(message: string): never {
  const error = new AuthorizationError(message);
  error.code = "APPROVAL_OWN";
  throw error;
}

/** Nobody decides a change they proposed, or their own pay (§4.3). */
async function assertMayDecide(actor: Pick<Viewer, "userId" | "permissions">, change: Pick<ChangeRow, "employeeId" | "proposedByUserId">): Promise<void> {
  if (!hasPermission(actor.permissions, APPROVE)) throw new AuthorizationError("You cannot approve pay changes");
  if (change.proposedByUserId && change.proposedByUserId === actor.userId) own("Whoever proposed a pay change cannot approve it; someone else does");
  const mine = await employeeOfUser(actor.userId);
  if (mine && mine._id === change.employeeId) own("Nobody approves their own pay change");
}

const text = (value: string | null | undefined, max: number) => value?.trim().slice(0, max) || null;
const who = (employee: { code: string; name: string }) => `${employee.name} (${employee.code})`;

// ---------------------------------------------------------------------------
// Reading

function changeInScope(scope: Viewer["scope"]): SQL | undefined {
  return employeeInScope(scope, hrPayChanges.employeeId);
}

async function changeRows(where: SQL | undefined, executor: Executor = getDb()) {
  return executor
    .select({
      change: hrPayChanges,
      employeeCode: employees.code,
      employeeName: employees.name,
      batchName: hrPayChangeBatches.name,
      rateFrom: employeePayRates.effectiveFrom,
      arrearsAmount: employeeOneOffItems.amount,
      arrearsStatus: employeeOneOffItems.status,
    })
    .from(hrPayChanges)
    .innerJoin(employees, eq(employees._id, hrPayChanges.employeeId))
    .leftJoin(hrPayChangeBatches, eq(hrPayChangeBatches._id, hrPayChanges.batchId))
    .leftJoin(employeePayRates, eq(employeePayRates._id, hrPayChanges.payRateId))
    .leftJoin(employeeOneOffItems, eq(employeeOneOffItems._id, hrPayChanges.arrearsOneOffId))
    .where(where)
    .orderBy(desc(hrPayChanges.createdAt), desc(hrPayChanges._id));
}

type ChangeJoin = Awaited<ReturnType<typeof changeRows>>[number];

function viewOf(row: ChangeJoin, viewer: Viewer, mine: string | null): PayChangeView {
  const { change } = row;
  const open = change.status === "pending" || change.status === "draft";
  const decide =
    change.status === "pending" &&
    hasPermission(viewer.permissions, APPROVE) &&
    change.proposedByUserId !== viewer.userId &&
    change.employeeId !== mine;
  const cancel = open && (change.proposedByUserId === viewer.userId || hasPermission(viewer.permissions, PROPOSE) || hasPermission(viewer.permissions, APPROVE));
  return {
    id: change._id,
    employee: { id: change.employeeId, code: row.employeeCode, name: row.employeeName },
    batch: change.batchId && row.batchName ? { id: change.batchId, name: row.batchName } : null,
    payType: change.payType,
    fromAmount: change.fromAmount,
    toAmount: change.toAmount,
    percent: changePercent(change.fromAmount, change.toAmount),
    effectiveFrom: change.effectiveFrom,
    reason: change.reason ?? null,
    status: change.status,
    proposedBy: change.proposedByName ?? null,
    proposedAt: change.createdAt.toISOString(),
    decidedBy: change.decidedByName ?? null,
    decidedAt: change.decidedAt?.toISOString() ?? null,
    rateFrom: row.rateFrom ?? null,
    arrears: row.arrearsAmount === null || row.arrearsAmount === undefined ? null : { amount: row.arrearsAmount, paid: row.arrearsStatus === "applied" },
    can: { decide, cancel },
  };
}

async function viewsOf(rows: ChangeJoin[], viewer: Viewer): Promise<PayChangeView[]> {
  const mine = (await employeeOfUser(viewer.userId))?._id ?? null;
  return rows.map((row) => viewOf(row, viewer, mine));
}

export async function getPayChange(id: string, viewer: Viewer, executor: Executor = getDb()): Promise<PayChangeView> {
  assertCanView(viewer);
  const [row] = isValidId(id) ? await changeRows(and(eq(hrPayChanges._id, id), changeInScope(viewer.scope)), executor) : [];
  if (!row) throw new NotFoundError("Pay change");
  return (await viewsOf([row], viewer))[0]!;
}

/** HR → Payroll → Pay changes: the changes of the viewer's branches, newest first; drafts live in their batch. */
export async function listPayChanges(viewer: Viewer, query: { status?: PayChangeStatus; employeeId?: string; batchId?: string } = {}): Promise<PayChangeView[]> {
  assertCanView(viewer);
  const rows = await changeRows(
    and(
      changeInScope(viewer.scope),
      query.status ? eq(hrPayChanges.status, query.status) : query.batchId ? undefined : ne(hrPayChanges.status, "draft"),
      query.employeeId && isValidId(query.employeeId) ? eq(hrPayChanges.employeeId, query.employeeId) : undefined,
      query.batchId && isValidId(query.batchId) ? eq(hrPayChanges.batchId, query.batchId) : undefined,
    ),
  );
  return viewsOf(rows.slice(0, 500), viewer);
}

/** Today on the business's clock: the day a new batch starts from by default. */
export async function payChangesToday(now = new Date()): Promise<string> {
  return businessDay(now, (await accountingContext()).timezone);
}

/** The card on the Pay tab: someone's changes, and what the viewer may do. */
export interface EmployeePayChanges {
  employee: { id: string; code: string; name: string };
  changes: PayChangeView[];
  current: { payType: PayType; amount: number; effectiveFrom: string } | null;
  lockedThrough: string | null;
  today: string;
  currency: string;
  /** Approvals of pay changes are on: a change waits in HR → Approvals. */
  approvalsOn: boolean;
  can: { propose: boolean; setDirectly: boolean };
}

export async function employeePayChanges(employeeId: string, viewer: Viewer): Promise<EmployeePayChanges> {
  assertCanView(viewer);
  const hr = await settingsOn();
  const employee = await loadPayEmployee(employeeId, viewer.scope);
  const { currency, timezone } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const [rows, rates, lockedThrough] = await Promise.all([
    changeRows(and(eq(hrPayChanges.employeeId, employee._id), ne(hrPayChanges.status, "draft"))),
    ratesOf(getDb(), employee._id),
    payLockedThrough(employee._id),
  ]);
  const current = rateOn(rates, today);
  return {
    employee: { id: employee._id, code: employee.code, name: employee.name },
    changes: await viewsOf(rows.slice(0, 100), viewer),
    current: current ? { payType: current.payType, amount: current.amount, effectiveFrom: current.effectiveFrom } : null,
    lockedThrough,
    today,
    currency,
    approvalsOn: approvalsOnFor(hr, "pay_change"),
    can: { propose: hasPermission(viewer.permissions, PROPOSE) && employee.status === "active", setDirectly: hasPermission(viewer.permissions, APPROVE) },
  };
}

async function ratesOf(executor: Executor, employeeId: string) {
  return executor
    .select({ _id: employeePayRates._id, effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount, overtimeHourlyRate: employeePayRates.overtimeHourlyRate })
    .from(employeePayRates)
    .where(eq(employeePayRates.employeeId, employeeId))
    .orderBy(asc(employeePayRates.effectiveFrom));
}

// ---------------------------------------------------------------------------
// What a change is

const PROBLEM_WORDS: Record<PayChangeProblem, { field: string; message: (name: string, day: string) => string; code?: string }> = {
  no_rate: { field: "effectiveFrom", message: (name, day) => `${name} has no rate on ${day}: set the first one on the Pay tab` },
  same_amount: { field: "toAmount", message: () => "That is the rate already" },
  before_hire: { field: "effectiveFrom", message: (name) => `${name} had not joined yet` },
  after_end: { field: "effectiveFrom", message: (name) => `${name}'s employment ends before that day` },
  later_rate: { field: "effectiveFrom", message: (_name, day) => `A rate from ${day} is already set: change that one instead`, code: "PAY_CHANGE_LATER_RATE" },
};

function refuseProblem(problem: PayChangeProblem, employee: { name: string }, day: string): never {
  const words = PROBLEM_WORDS[problem];
  const message = words.message(employee.name, day);
  if (words.code) throw new ApiError(message, 409, words.code);
  throw new ValidationError({ [words.field]: [message] });
}

/** Someone's change worked out: the rate it starts from and the new one, checked against the rules. */
async function workOut(
  executor: Executor,
  employee: PayEmployee,
  input: { effectiveFrom: string; toAmount?: number | null; percent?: number | null },
  currency: string,
): Promise<{ from: { payType: PayType; amount: number }; toAmount: number } | { problem: PayChangeProblem; day: string }> {
  const [rates, lockedThrough] = await Promise.all([ratesOf(executor, employee._id), payLockedThrough(employee._id, executor)]);
  const current = rateOn(rates, input.effectiveFrom);
  const toAmount =
    input.toAmount !== null && input.toAmount !== undefined ? Math.max(0, Number(input.toAmount)) : current ? raisedAmount(current.amount, "percent", Number(input.percent ?? 0), currency) : 0;
  const later = laterRateFrom(rates, rateWriteDay(input.effectiveFrom, lockedThrough));
  const problem = payChangeProblem({ current, toAmount, effectiveFrom: input.effectiveFrom, hireDate: employee.hireDate, endDate: employee.endDate, laterRateFrom: later });
  if (problem) return { problem, day: problem === "later_rate" ? later! : input.effectiveFrom };
  return { from: { payType: current!.payType, amount: current!.amount }, toAmount };
}

async function assertNoneWaiting(executor: Executor, employee: PayEmployee, exceptId?: string): Promise<void> {
  const [waiting] = await executor
    .select({ _id: hrPayChanges._id })
    .from(hrPayChanges)
    .where(and(eq(hrPayChanges.employeeId, employee._id), eq(hrPayChanges.status, "pending"), exceptId ? ne(hrPayChanges._id, exceptId) : undefined))
    .limit(1);
  if (waiting) throw new ApiError(`A pay change for ${employee.name} already waits for approval: decide or withdraw it first`, 409, "PAY_CHANGE_WAITING");
}

const actorColumns = (prefix: "proposedBy" | "decidedBy", actor: Pick<Actor, "userId" | "name">) => {
  const { userId, name } = actorValues(actor);
  return prefix === "proposedBy" ? { proposedByUserId: userId, proposedByName: name } : { decidedByUserId: userId, decidedByName: name };
};

// ---------------------------------------------------------------------------
// Proposing one

/**
 * One person's change (§4.11): a new rate, or a percent of the rate on its
 * day, from a day on, and why. It waits for approval: in its chain while
 * approvals of pay changes are on (whoever decides hears), else for anyone
 * who approves pay changes, in one step.
 */
export async function proposePayChange(input: PayChangeProposeInput, actor: Actor): Promise<PayChangeView> {
  assertCanPropose(actor);
  const hr = await settingsOn();
  const employee = await loadPayEmployee(input.employeeId, actor.scope);
  if (employee.status !== "active") throw new ApiError(`${employee.name}'s employment has ended`, 409, "EMPLOYMENT_ENDED");
  const { currency } = await accountingContext();
  const chain = approvalsOnFor(hr, "pay_change");
  const outcome = await withTransaction("hr.pay-change.propose", async (tx) => {
    await assertNoneWaiting(tx, employee);
    const worked = await workOut(tx, employee, input, currency);
    if ("problem" in worked) refuseProblem(worked.problem, employee, worked.day);
    const [row] = await tx
      .insert(hrPayChanges)
      .values({
        employeeId: employee._id,
        fromAmount: worked.from.amount,
        toAmount: quantizeAmount(worked.toAmount, currency),
        payType: worked.from.payType,
        effectiveFrom: input.effectiveFrom,
        reason: text(input.reason, PAY_CHANGE_LIMITS.reason),
        status: "pending",
        ...actorColumns("proposedBy", actor),
      })
      .returning({ _id: hrPayChanges._id });
    const started = chain ? await startApproval(tx, { kind: "pay_change", id: row!._id, employeeId: employee._id }, { hr, requesterUserId: actor.userId }) : null;
    return { id: row!._id, started };
  });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "payChange",
    resourceId: outcome.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      // P34: never an amount.
      after: { status: "pending", effectiveFrom: input.effectiveFrom },
      summary: `Pay change proposed for ${who(employee)}, from ${input.effectiveFrom}`,
    },
  });
  if (outcome.started) await announceApprovalStarted(actor, outcome.started, `${employee.code} ${employee.name}`);
  return getPayChange(outcome.id, actor);
}

const quantizeAmount = (value: number, currency: string) => raisedAmount(value, "fixed", 0, currency);

/**
 * Probation's "Confirm" with a new rate (§4.10): proposed from the day they
 * are confirmed, as any other change. `checkPayChangeOnConfirm` first, so a
 * change that cannot be proposed stops the confirmation before it is saved.
 */
export async function checkPayChangeOnConfirm(actor: Pick<Viewer, "permissions" | "scope">, employeeId: string, confirmedOn: string, input: PayChangeOnConfirmInput): Promise<void> {
  assertCanPropose(actor);
  await settingsOn();
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const { currency } = await accountingContext();
  await assertNoneWaiting(getDb(), employee);
  const worked = await workOut(getDb(), employee, { effectiveFrom: confirmedOn, toAmount: input.toAmount, percent: input.percent }, currency);
  if ("problem" in worked) refuseProblem(worked.problem, employee, worked.day);
}

export async function proposePayChangeOnConfirm(actor: Actor, employeeId: string, confirmedOn: string, input: PayChangeOnConfirmInput): Promise<PayChangeView> {
  return proposePayChange({ employeeId, effectiveFrom: confirmedOn, toAmount: input.toAmount, percent: input.percent, reason: input.reason?.trim() || "Confirmed after probation" }, actor);
}

// ---------------------------------------------------------------------------
// Deciding

async function loadChange(executor: Executor, id: string, scope: Viewer["scope"]): Promise<ChangeRow & { employeeCode: string; employeeName: string }> {
  const [row] = isValidId(id)
    ? await executor
        .select({ change: hrPayChanges, employeeCode: employees.code, employeeName: employees.name })
        .from(hrPayChanges)
        .innerJoin(employees, eq(employees._id, hrPayChanges.employeeId))
        .where(and(eq(hrPayChanges._id, id), changeInScope(scope)))
        .limit(1)
    : [];
  if (!row) throw new NotFoundError("Pay change");
  return { ...row.change, employeeCode: row.employeeCode, employeeName: row.employeeName };
}

function notPending(): never {
  throw new ApiError("Only a pay change waiting for approval can be decided", 409, "PAY_CHANGE_NOT_PENDING");
}

/**
 * Approves or refuses a waiting change. While approvals of pay changes are
 * on this decides the step it waits at (lib/hr/approvals.ts, whoever may
 * decide it); off, it is decided in one step by someone who approves pay
 * changes, and any step left open is closed.
 */
export async function decidePayChange(id: string, input: PayChangeDecisionInput, actor: Actor): Promise<PayChangeView> {
  const hr = await settingsOn();
  const change = await loadChange(getDb(), id, actor.scope);
  if (change.status !== "pending") notPending();
  const step = approvalsOnFor(hr, "pay_change") ? await pendingStepOf("pay_change", change._id) : null;
  if (step) {
    await decideApproval(step._id, { decision: input.decision, note: input.note }, actor);
    return getPayChange(change._id, actor);
  }
  await assertMayDecide(actor, change);
  const mark: MarkSteps = (tx) => closeOpenApprovals(tx, "pay_change", change._id, "skipped").then(() => undefined);
  if (input.decision === "approve") await applyChange(change._id, { note: input.note ?? null }, actor, mark);
  else await refuseChange(change._id, { note: input.note ?? null }, actor, mark);
  return getPayChange(change._id, actor);
}

/** The last step of a pay change's chain approved (lib/hr/approvals.ts): the rate written, the steps marked in the same transaction. */
export async function finishPayChangeApproval(id: string, input: { note: string | null }, actor: Actor, markSteps: MarkSteps): Promise<void> {
  await applyChange(id, input, actor, markSteps);
}

/** A pay change's step refused (lib/hr/approvals.ts). */
export async function finishPayChangeRejection(id: string, input: { note: string | null }, actor: Actor, markSteps: MarkSteps): Promise<void> {
  await refuseChange(id, input, actor, markSteps);
}

/** The approved pay runs from the change's day, as this person's line paid them, and the days they paid. */
async function arrearsOf(tx: Tx, change: ChangeRow, employee: PayEmployee, hr: HrSettings, currency: string): Promise<Arrears> {
  const lines = await tx
    .select({
      lineId: payRunLines._id,
      runId: payRuns._id,
      number: payRuns.number,
      periodStart: payRuns.periodStart,
      periodEnd: payRuns.periodEnd,
      daysInPeriod: payRunLines.daysInPeriod,
      absence: sql<boolean>`exists (select 1 from ${payRunItems} where ${payRunItems.payRunLineId} = ${payRunLines._id} and ${payRunItems.kind} = 'absence')`,
    })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        eq(payRunLines.employeeId, employee._id),
        eq(payRunLines.active, true),
        eq(payRuns.kind, "regular"),
        inArray(payRuns.status, ["approved", "part_paid", "paid"]),
        gte(payRuns.periodEnd, change.effectiveFrom),
      ),
    );
  if (lines.length === 0) return { lines: [], total: 0 };
  const runs: ArrearsRun[] = lines.map((line) => ({
    runId: line.runId,
    number: line.number,
    periodStart: line.periodStart,
    periodEnd: line.periodEnd,
    daysInPeriod: Number(line.daysInPeriod),
    absenceDeducted: Boolean(line.absence),
  }));
  const from = change.effectiveFrom > employee.hireDate ? change.effectiveFrom : employee.hireDate;
  const to = runs.reduce((last, run) => (run.periodEnd > last ? run.periodEnd : last), from);
  const [rates, time, leave, holidays, [person]] = await Promise.all([
    ratesOf(tx, employee._id),
    payableMinutesFor({ employeeIds: [employee._id], from, to, settings: hr }, tx),
    tx
      .select({ fromDay: hrLeaveRequests.fromDay, toDay: hrLeaveRequests.toDay, startsHalf: hrLeaveRequests.startsHalf, endsHalf: hrLeaveRequests.endsHalf, paid: hrLeaveTypes.paid })
      .from(hrLeaveRequests)
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(and(eq(hrLeaveRequests.employeeId, employee._id), eq(hrLeaveRequests.status, "approved"), lte(hrLeaveRequests.fromDay, to), gte(hrLeaveRequests.toDay, from))),
    holidaysBetween(tx, from, to),
    tx.select({ overtimeEligible: employees.overtimeEligible }).from(employees).where(eq(employees._id, employee._id)).limit(1),
  ]);
  const theirHolidays = holidays.filter((holiday) => holiday.locationId === null || holiday.locationId === employee.homeLocationId);
  const holidayDays = new Set(theirHolidays.map((holiday) => holiday.day));
  const payable = time.get(employee._id);
  // Overtime paid as overtime keeps its own rate: only the ordinary minutes are priced again.
  const paidOvertime = (hr.overtime.dailyAfterHours !== null || hr.overtime.weeklyAfterHours !== null) && Boolean(person?.overtimeEligible);
  const workedMinutes = new Map<string, number>();
  for (const day of payable?.days ?? []) workedMinutes.set(day.day, Math.max(0, day.workedMinutes - (paidOvertime ? day.overtimeMinutes : 0)));
  const unpaidLeave = new Map<string, number>();
  const paidLeave = new Map<string, number>();
  for (const request of leave) {
    const first = request.fromDay > from ? request.fromDay : from;
    const last = request.toDay < to ? request.toDay : to;
    for (const day of daysBetween(first, last)) {
      if (!isWorkDay(day, employee.workDays) || holidayDays.has(day)) continue;
      const single = request.fromDay === request.toDay;
      const half = single ? request.startsHalf || request.endsHalf : (day === request.fromDay && request.startsHalf) || (day === request.toDay && request.endsHalf);
      const target = request.paid ? paidLeave : unpaidLeave;
      target.set(day, (target.get(day) ?? 0) + (half ? 0.5 : 1));
    }
  }
  const paidHolidays = new Set(theirHolidays.filter((holiday) => holiday.paid && isWorkDay(holiday.day, employee.workDays)).map((holiday) => holiday.day));
  return arrearsFor({
    effectiveFrom: change.effectiveFrom,
    payType: change.payType,
    toAmount: change.toAmount,
    rates,
    employment: { hireDate: employee.hireDate, endDate: employee.endDate },
    runs,
    days: { workedMinutes, unpaidLeave, paidLeave, absent: new Set(payable?.absentDays ?? []), paidHolidays },
    prorateBy: hr.prorateBy,
    workDays: employee.workDays,
    weeklyHours: hr.weeklyHours,
    currency,
  });
}

async function refreshBatch(tx: Tx, batchId: string | null): Promise<void> {
  if (!batchId) return;
  const rows = await tx.select({ status: hrPayChanges.status }).from(hrPayChanges).where(eq(hrPayChanges.batchId, batchId));
  await tx
    .update(hrPayChangeBatches)
    .set({ status: batchStatusOf(rows.map((row) => row.status)), updatedAt: new Date() })
    .where(eq(hrPayChangeBatches._id, batchId));
}

/**
 * Approved (Q21): the rate written through lib/hr/pay-rates.ts and, when the
 * change reaches back into approved pay runs, their arrears as one pending
 * one-off for the next run; the change `applied`. A run of this person in
 * review over the new rate's days is decided first, so it is neither paid at
 * the old rate unseen nor paid twice.
 */
async function applyChange(id: string, input: { note: string | null }, actor: Actor, markSteps: MarkSteps): Promise<void> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const { currency } = await accountingContext();
  const current = await loadChange(getDb(), id, actor.scope);
  const employee = await loadPayEmployee(current.employeeId, actor.scope);
  const outcome = await withTransaction("hr.pay-change.apply", async (tx) => {
    const [change] = await tx.select().from(hrPayChanges).where(eq(hrPayChanges._id, id)).for("update");
    if (!change || change.status !== "pending") notPending();
    const lockedThrough = await payLockedThrough(employee._id, tx);
    const writeDay = rateWriteDay(change.effectiveFrom, lockedThrough);
    const [inReview] = await tx
      .select({ number: payRuns.number })
      .from(payRunLines)
      .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
      .where(and(eq(payRunLines.employeeId, employee._id), eq(payRunLines.active, true), eq(payRuns.status, "in_review"), gte(payRuns.periodEnd, writeDay)))
      .limit(1);
    if (inReview) throw new ApiError(`Pay run ${inReview.number} pays ${employee.name} over these days and is in review: approve it or send it back first`, 409, "PAY_CHANGE_RUN_IN_REVIEW");
    const arrears = await arrearsOf(tx, change, employee, hr, currency);
    const before = rateOn(await ratesOf(tx, employee._id), change.effectiveFrom);
    const written = await writeApprovedRate(
      tx,
      employee,
      {
        effectiveFrom: change.effectiveFrom,
        payType: change.payType,
        amount: change.toAmount,
        // A figure set by hand for one hour of overtime goes on with the new rate.
        overtimeHourlyRate: before?.payType === change.payType ? (before.overtimeHourlyRate ?? null) : null,
        note: writeDay === change.effectiveFrom ? "Pay change" : `Pay change from ${change.effectiveFrom}; arrears before ${writeDay}`,
      },
      actor,
      currency,
    );
    let oneOffId: string | null = null;
    if (arrears.total !== 0) {
      const [row] = await tx
        .insert(employeeOneOffItems)
        .values({
          employeeId: employee._id,
          section: "earning",
          name: `${ARREARS_NAME} from ${change.effectiveFrom}`,
          amount: arrears.total,
          note: arrearsNote(change.effectiveFrom, arrears.lines),
          kind: "arrears",
          sourceId: change._id,
          taxable: true,
          // Back pay of basic pay: part of the provident fund's base when basic pay is.
          pfBase: true,
          createdByUserId: actorValues(actor).userId,
          createdByName: actorValues(actor).name,
        })
        .returning({ _id: employeeOneOffItems._id });
      oneOffId = row!._id;
    }
    const now = new Date();
    await tx
      .update(hrPayChanges)
      .set({ status: "applied", payRateId: written.rateId, arrearsOneOffId: oneOffId, ...actorColumns("decidedBy", actor), decidedAt: now, version: sql`${hrPayChanges.version} + 1`, updatedAt: now })
      .where(eq(hrPayChanges._id, change._id));
    await markSteps(tx);
    await refreshBatch(tx, change.batchId);
    return { change, rateFrom: written.from, runs: arrears.lines.length };
  });
  await audit(actor.audit, {
    action: "APPROVAL",
    resource: "payChange",
    resourceId: id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      before: { status: "pending" },
      // P34: what happened and from when, never an amount.
      after: { status: "applied", effectiveFrom: outcome.change.effectiveFrom, rateFrom: outcome.rateFrom, arrearsRuns: outcome.runs, ...(input.note ? { note: input.note } : {}) },
      summary:
        `Pay change for ${who(employee)} approved: the new rate from ${outcome.rateFrom}` +
        (outcome.runs > 0 ? `, back pay of ${outcome.runs} approved ${outcome.runs === 1 ? "pay run" : "pay runs"} as a one-off for the next run` : ""),
    },
  });
  await tellProposer(outcome.change, employee, "approved", actor);
}

async function refuseChange(id: string, input: { note: string | null }, actor: Actor, markSteps: MarkSteps): Promise<void> {
  const employee = await loadChange(getDb(), id, actor.scope);
  const change = await withTransaction("hr.pay-change.refuse", async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(hrPayChanges)
      .set({ status: "rejected", ...actorColumns("decidedBy", actor), decidedAt: now, version: sql`${hrPayChanges.version} + 1`, updatedAt: now })
      .where(and(eq(hrPayChanges._id, id), eq(hrPayChanges.status, "pending")))
      .returning();
    if (!row) notPending();
    await markSteps(tx);
    await refreshBatch(tx, row.batchId);
    return row;
  });
  await audit(actor.audit, {
    action: "REJECTION",
    resource: "payChange",
    resourceId: id,
    resourceName: `${employee.employeeCode} ${employee.employeeName}`,
    changes: {
      before: { status: "pending" },
      after: { status: "rejected", ...(input.note ? { note: input.note } : {}) },
      summary: `Pay change for ${employee.employeeName} (${employee.employeeCode}) from ${change.effectiveFrom} refused`,
    },
  });
  await tellProposer(change, { code: employee.employeeCode, name: employee.employeeName }, "rejected", actor);
}

/** Withdraws a change still waiting (or a draft line): its steps cancelled. */
export async function cancelPayChange(id: string, actor: Actor): Promise<PayChangeView> {
  await settingsOn();
  const change = await loadChange(getDb(), id, actor.scope);
  const mayCancel = change.proposedByUserId === actor.userId || hasPermission(actor.permissions, PROPOSE) || hasPermission(actor.permissions, APPROVE);
  if (!mayCancel) throw new AuthorizationError("You cannot withdraw this pay change");
  if (change.status !== "pending" && change.status !== "draft") throw new ApiError("Only a pay change still waiting can be withdrawn", 409, "PAY_CHANGE_NOT_PENDING");
  await withTransaction("hr.pay-change.cancel", async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(hrPayChanges)
      .set({ status: "cancelled", version: sql`${hrPayChanges.version} + 1`, updatedAt: now })
      .where(and(eq(hrPayChanges._id, id), inArray(hrPayChanges.status, ["pending", "draft"])))
      .returning({ _id: hrPayChanges._id });
    if (!row) throw new ApiError("This pay change was decided meanwhile", 409, "PAY_CHANGE_NOT_PENDING");
    await closeOpenApprovals(tx, "pay_change", id, "cancelled", now);
    await refreshBatch(tx, change.batchId);
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payChange",
    resourceId: id,
    resourceName: `${change.employeeCode} ${change.employeeName}`,
    changes: { before: { status: change.status }, after: { status: "cancelled" }, summary: `Pay change for ${change.employeeName} (${change.employeeCode}) from ${change.effectiveFrom} withdrawn` },
  });
  return getPayChange(id, actor);
}

/** Whoever proposed it hears it was decided (`hr_approval_decided`), never the amount; not when they decided it themselves. */
async function tellProposer(change: Pick<ChangeRow, "_id" | "proposedByUserId" | "effectiveFrom" | "employeeId">, employee: { code: string; name: string }, decision: "approved" | "rejected", actor: Pick<Actor, "userId" | "name">): Promise<void> {
  try {
    if (!change.proposedByUserId || change.proposedByUserId === actor.userId) return;
    const [row] = await getDb()
      .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, status: users.status, preferences: users.preferences })
      .from(users)
      .where(eq(users.id, change.proposedByUserId))
      .limit(1);
    if (!row || row.status !== USER_ACCOUNT_STATUS.ACTIVE) return;
    await dispatchNotification({
      type: "hr_approval_decided",
      channels: IN_APP_ONLY,
      recipients: [{ userId: row.id, name: row.name, email: row.email, phone: row.phone || undefined, locale: row.preferences?.language || undefined }],
      link: `/hr/employees/${change.employeeId}?tab=pay`,
      data: { subjectKind: "pay_change", subjectId: change._id },
      dedupeKey: `hr_approval_decided:pay_change:${change._id}`,
      render: (t) => {
        const values = { name: employee.name, code: employee.code, by: actor.name, day: change.effectiveFrom };
        return {
          title:
            decision === "approved"
              ? t("hr.payChanges.notices.approvedTitle", "{name}'s pay change is approved", values)
              : t("hr.payChanges.notices.refusedTitle", "{name}'s pay change was refused", values),
          message:
            decision === "approved"
              ? t("hr.payChanges.notices.approvedMessage", "{by} approved the new rate of {name} ({code}) from {day}.", values)
              : t("hr.payChanges.notices.refusedMessage", "{by} refused the new rate of {name} ({code}) from {day}.", values),
          actionLabel: t("hr.payChanges.notices.action", "Open the pay"),
        };
      },
    });
  } catch (error) {
    // A notice never undoes a decision.
    console.error("hr notice pay change decided failed:", error);
  }
}

// ---------------------------------------------------------------------------
// Batches

export interface PayChangeBatchView {
  id: string;
  name: string;
  effectiveFrom: string;
  basis: PayChangeBasis;
  value: number;
  status: PayChangeStatus;
  createdBy: string | null;
  createdAt: string;
  /** The viewer's branches' lines. */
  changes: PayChangeView[];
  counts: Record<PayChangeStatus, number>;
}

export interface PayChangeBatchCreated {
  batch: PayChangeBatchView;
  /** People the batch left out, and why. */
  skipped: Array<{ employeeId: string; code: string; name: string; reason: PayChangeProblem | "waiting" | "ended" | "already_proposed" }>;
}

const EMPTY_COUNTS = (): Record<PayChangeStatus, number> => ({ draft: 0, pending: 0, approved: 0, rejected: 0, applied: 0, cancelled: 0 });

async function batchRow(id: string) {
  const [row] = isValidId(id) ? await getDb().select().from(hrPayChangeBatches).where(eq(hrPayChangeBatches._id, id)).limit(1) : [];
  if (!row) throw new NotFoundError("Pay change batch");
  return row;
}

export async function getPayChangeBatch(id: string, viewer: Viewer): Promise<PayChangeBatchView> {
  assertCanView(viewer);
  const batch = await batchRow(id);
  const changes = await viewsOf(await changeRows(and(eq(hrPayChanges.batchId, batch._id), changeInScope(viewer.scope))), viewer);
  const counts = EMPTY_COUNTS();
  for (const change of changes) counts[change.status] += 1;
  return {
    id: batch._id,
    name: batch.name,
    effectiveFrom: batch.effectiveFrom,
    basis: batch.basis,
    value: batch.value,
    status: batch.status,
    createdBy: batch.createdByName ?? null,
    createdAt: batch.createdAt.toISOString(),
    changes: changes.sort((a, b) => a.employee.name.localeCompare(b.employee.name)),
    counts,
  };
}

export interface PayChangeBatchSummary {
  id: string;
  name: string;
  effectiveFrom: string;
  basis: PayChangeBasis;
  value: number;
  status: PayChangeStatus;
  people: number;
  waiting: number;
  /** Made from an appraisal round: each line has its own band's percent, not `value`. */
  fromAppraisal: boolean;
  createdBy: string | null;
  createdAt: string;
}

/** The batches with someone of the viewer's branches in them, newest first. */
export async function listPayChangeBatches(viewer: Viewer): Promise<PayChangeBatchSummary[]> {
  assertCanView(viewer);
  const rows = await getDb()
    .select({
      batch: hrPayChangeBatches,
      people: sql<number>`count(${hrPayChanges._id})::int`,
      waiting: sql<number>`count(${hrPayChanges._id}) filter (where ${hrPayChanges.status} = 'pending')::int`,
      fromAppraisal: sql<boolean>`bool_or(${hrPayChanges.appraisalId} is not null)`,
    })
    .from(hrPayChangeBatches)
    .innerJoin(hrPayChanges, eq(hrPayChanges.batchId, hrPayChangeBatches._id))
    .where(changeInScope(viewer.scope))
    .groupBy(hrPayChangeBatches._id)
    .orderBy(desc(hrPayChangeBatches.createdAt))
    .limit(200);
  return rows.map(({ batch, people, waiting, fromAppraisal }) => ({
    id: batch._id,
    name: batch.name,
    effectiveFrom: batch.effectiveFrom,
    basis: batch.basis,
    value: batch.value,
    status: batch.status,
    people: Number(people),
    waiting: Number(waiting),
    fromAppraisal: Boolean(fromAppraisal),
    createdBy: batch.createdByName ?? null,
    createdAt: batch.createdAt.toISOString(),
  }));
}

/**
 * A raise for many (§4.11): everyone active in the viewer's branches, or a
 * branch, a department or the people chosen, each rate on the day raised by
 * the percent or the amount. It is a draft: each line may be changed or
 * taken out, then the batch is submitted. Someone without a rate that day,
 * already waiting for a change, or whose new rate breaks a rule is left out
 * and listed.
 *
 * From a closed appraisal round (§4.13): the people whose shared appraisal
 * suggests a raise, each by their own band's percent, the line keeping its
 * appraisal; an appraisal already proposed (and not refused or withdrawn) is
 * left out. Scores are private, so this takes `hr.view_private` too.
 */
export async function createPayChangeBatch(input: PayChangeBatchInput, actor: Actor): Promise<PayChangeBatchCreated> {
  assertCanPropose(actor);
  const hr = await settingsOn();
  const { currency } = await accountingContext();
  const round = input.appraisalCycleId ? await roundRaisesFor(input.appraisalCycleId, hr, actor) : null;
  const employeeIds = round ? [...round.keys()].filter((id) => !input.employeeIds?.length || input.employeeIds.includes(id)) : input.employeeIds;
  if (round && employeeIds?.length === 0) throw new ValidationError({ appraisalCycleId: ["Nobody in this round was shared a raise"] });
  const people = await getDb()
    .select({ _id: employees._id, code: employees.code, name: employees.name })
    .from(employees)
    .where(
      and(
        eq(employees.status, "active"),
        employeeInScope(actor.scope),
        input.locationId ? eq(employees.homeLocationId, input.locationId) : undefined,
        input.departmentId ? eq(employees.departmentId, input.departmentId) : undefined,
        employeeIds?.length ? inArray(employees._id, employeeIds.filter(isValidId)) : undefined,
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code))
    .limit(PAY_CHANGE_LIMITS.batchPeople + 1);
  if (people.length > PAY_CHANGE_LIMITS.batchPeople) throw new ValidationError({ employeeIds: [`At most ${PAY_CHANGE_LIMITS.batchPeople} people in one batch`] });
  if (people.length === 0) throw new ValidationError({ employeeIds: ["Nobody chosen can be given this change"] });
  const skipped: PayChangeBatchCreated["skipped"] = [];
  const outcome = await withTransaction("hr.pay-change.batch.create", async (tx) => {
    const [batch] = await tx
      .insert(hrPayChangeBatches)
      .values({ name: input.name.trim(), effectiveFrom: input.effectiveFrom, basis: input.basis, value: input.value, status: "draft", createdByUserId: actorValues(actor).userId, createdByName: actorValues(actor).name })
      .returning({ _id: hrPayChangeBatches._id });
    const rows: Array<typeof hrPayChanges.$inferInsert> = [];
    const waiting = new Set(
      (
        await tx
          .select({ employeeId: hrPayChanges.employeeId })
          .from(hrPayChanges)
          .where(and(inArray(hrPayChanges.employeeId, people.map((person) => person._id)), eq(hrPayChanges.status, "pending")))
      ).map((row) => row.employeeId),
    );
    const proposed = new Set(
      round
        ? (
            await tx
              .select({ appraisalId: hrPayChanges.appraisalId })
              .from(hrPayChanges)
              .where(and(inArray(hrPayChanges.appraisalId, [...round.values()].map((raise) => raise.appraisalId)), notInArray(hrPayChanges.status, ["rejected", "cancelled"])))
          ).map((row) => row.appraisalId)
        : [],
    );
    for (const person of people) {
      const raise = round?.get(person._id);
      if (raise && proposed.has(raise.appraisalId)) {
        skipped.push({ employeeId: person._id, code: person.code, name: person.name, reason: "already_proposed" });
        continue;
      }
      if (waiting.has(person._id)) {
        skipped.push({ employeeId: person._id, code: person.code, name: person.name, reason: "waiting" });
        continue;
      }
      const employee = await loadPayEmployee(person._id, actor.scope, tx);
      const [rates, lockedThrough] = await Promise.all([ratesOf(tx, employee._id), payLockedThrough(employee._id, tx)]);
      const current = rateOn(rates, input.effectiveFrom);
      const toAmount = current ? raisedAmount(current.amount, input.basis, raise?.percent ?? input.value, currency) : 0;
      const problem = payChangeProblem({
        current,
        toAmount,
        effectiveFrom: input.effectiveFrom,
        hireDate: employee.hireDate,
        endDate: employee.endDate,
        laterRateFrom: laterRateFrom(rates, rateWriteDay(input.effectiveFrom, lockedThrough)),
      });
      if (problem) {
        skipped.push({ employeeId: person._id, code: person.code, name: person.name, reason: problem });
        continue;
      }
      rows.push({
        employeeId: employee._id,
        batchId: batch!._id,
        fromAmount: current!.amount,
        toAmount,
        payType: current!.payType,
        effectiveFrom: input.effectiveFrom,
        reason: text(input.reason, PAY_CHANGE_LIMITS.reason) ?? input.name.trim(),
        appraisalId: raise?.appraisalId ?? null,
        status: "draft",
        ...actorColumns("proposedBy", actor),
      });
    }
    if (rows.length === 0) throw new ValidationError({ employeeIds: ["Nobody chosen can be given this change"] });
    await tx.insert(hrPayChanges).values(rows);
    return { id: batch!._id, people: rows.length };
  });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "payChange",
    resourceId: outcome.id,
    resourceName: input.name.trim(),
    changes: { after: { batch: input.name.trim(), effectiveFrom: input.effectiveFrom, basis: input.basis, people: outcome.people }, summary: `Pay change batch "${input.name.trim()}" drafted for ${outcome.people} ${outcome.people === 1 ? "person" : "people"}, from ${input.effectiveFrom}` },
  });
  return { batch: await getPayChangeBatch(outcome.id, actor), skipped };
}

async function draftBatch(id: string, actor: Actor) {
  assertCanPropose(actor);
  await settingsOn();
  const batch = await batchRow(id);
  if (batch.status !== "draft") throw new ApiError("Only a draft batch can be changed", 409, "PAY_CHANGE_BATCH_NOT_DRAFT");
  return batch;
}

/** One line of a draft batch: its new rate typed in, or taken out. */
export async function updatePayChangeBatchLine(batchId: string, changeId: string, input: { toAmount?: number; remove?: boolean }, actor: Actor): Promise<PayChangeBatchView> {
  const batch = await draftBatch(batchId, actor);
  const change = await loadChange(getDb(), changeId, actor.scope);
  if (change.batchId !== batch._id || change.status !== "draft") throw new NotFoundError("Pay change");
  const { currency } = await accountingContext();
  await withTransaction("hr.pay-change.batch.line", async (tx) => {
    if (input.remove) {
      await tx.delete(hrPayChanges).where(and(eq(hrPayChanges._id, change._id), eq(hrPayChanges.status, "draft")));
      return;
    }
    if (input.toAmount === undefined) return;
    const toAmount = quantizeAmount(input.toAmount, currency);
    if (toAmount === change.fromAmount) throw new ValidationError({ toAmount: ["That is the rate already"] });
    await tx.update(hrPayChanges).set({ toAmount, version: sql`${hrPayChanges.version} + 1`, updatedAt: new Date() }).where(and(eq(hrPayChanges._id, change._id), eq(hrPayChanges.status, "draft")));
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payChange",
    resourceId: batch._id,
    resourceName: batch.name,
    changes: { summary: input.remove ? `${change.employeeName} (${change.employeeCode}) taken out of pay change batch "${batch.name}"` : `New rate of ${change.employeeName} (${change.employeeCode}) changed in pay change batch "${batch.name}"` },
  });
  return getPayChangeBatch(batch._id, actor);
}

/**
 * Sends a draft batch for approval: every line waits, each in its own chain
 * while approvals of pay changes are on (whoever decides hears once, for the
 * batch). Checked again first: a line whose rate changed meanwhile stops it.
 */
export async function submitPayChangeBatch(batchId: string, actor: Actor): Promise<PayChangeBatchView> {
  const batch = await draftBatch(batchId, actor);
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const chain = approvalsOnFor(hr, "pay_change");
  const { currency } = await accountingContext();
  const started = await withTransaction("hr.pay-change.batch.submit", async (tx) => {
    const lines = await tx.select().from(hrPayChanges).where(and(eq(hrPayChanges.batchId, batch._id), eq(hrPayChanges.status, "draft")));
    if (lines.length === 0) throw new ValidationError({ batch: ["The batch has nobody in it"] });
    const all: ApprovalStarted[] = [];
    for (const line of lines) {
      const employee = await loadPayEmployee(line.employeeId, { locationIds: null, registerIds: null }, tx);
      await assertNoneWaiting(tx, employee, line._id);
      const worked = await workOut(tx, employee, { effectiveFrom: line.effectiveFrom, toAmount: line.toAmount }, currency);
      if ("problem" in worked) refuseProblem(worked.problem, employee, worked.day);
      if (worked.from.amount !== line.fromAmount || worked.from.payType !== line.payType) {
        throw new ApiError(`${employee.name}'s rate changed since the batch was drafted: take them out or draft it again`, 409, "PAY_CHANGE_RATE_CHANGED");
      }
      await tx.update(hrPayChanges).set({ status: "pending", version: sql`${hrPayChanges.version} + 1`, updatedAt: new Date() }).where(eq(hrPayChanges._id, line._id));
      if (chain) all.push(await startApproval(tx, { kind: "pay_change", id: line._id, employeeId: employee._id }, { hr, requesterUserId: actor.userId }));
    }
    await refreshBatch(tx, batch._id);
    return all;
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payChange",
    resourceId: batch._id,
    resourceName: batch.name,
    changes: { before: { status: "draft" }, after: { status: "pending" }, summary: `Pay change batch "${batch.name}" sent for approval` },
  });
  // One notice for the batch: the rest wait beside it in HR → Approvals.
  if (started[0]) await announceApprovalStarted(actor, started[0], batch.name);
  return getPayChangeBatch(batch._id, actor);
}

export interface PayChangeBatchDecided {
  batch: PayChangeBatchView;
  decided: number;
  /** Lines the viewer may not decide, or that could not be applied, and why. */
  failed: Array<{ id: string; name: string; message: string }>;
}

/** Approves or refuses every line of a batch still waiting that the viewer may decide, one by one. */
export async function decidePayChangeBatch(batchId: string, input: PayChangeDecisionInput, actor: Actor): Promise<PayChangeBatchDecided> {
  await settingsOn();
  if (!hasPermission(actor.permissions, APPROVE)) throw new AuthorizationError("You cannot approve pay changes");
  const batch = await batchRow(batchId);
  const lines = await changeRows(and(eq(hrPayChanges.batchId, batch._id), eq(hrPayChanges.status, "pending"), changeInScope(actor.scope)));
  const failed: PayChangeBatchDecided["failed"] = [];
  let decided = 0;
  for (const line of lines) {
    try {
      await decidePayChange(line.change._id, input, actor);
      decided += 1;
    } catch (error) {
      failed.push({ id: line.change._id, name: `${line.employeeName} (${line.employeeCode})`, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { batch: await getPayChangeBatch(batch._id, actor), decided, failed };
}

/** A draft batch thrown away, or the lines still waiting in a batch withdrawn. */
export async function cancelPayChangeBatch(batchId: string, actor: Actor): Promise<PayChangeBatchView> {
  assertCanPropose(actor);
  await settingsOn();
  const batch = await batchRow(batchId);
  if (batch.status !== "draft" && batch.status !== "pending") throw new ApiError("Only a batch still waiting can be withdrawn", 409, "PAY_CHANGE_NOT_PENDING");
  await withTransaction("hr.pay-change.batch.cancel", async (tx) => {
    const now = new Date();
    const open = await tx
      .update(hrPayChanges)
      .set({ status: "cancelled", version: sql`${hrPayChanges.version} + 1`, updatedAt: now })
      .where(and(eq(hrPayChanges.batchId, batch._id), inArray(hrPayChanges.status, ["draft", "pending"])))
      .returning({ _id: hrPayChanges._id });
    for (const row of open) await closeOpenApprovals(tx, "pay_change", row._id, "cancelled", now);
    await refreshBatch(tx, batch._id);
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payChange",
    resourceId: batch._id,
    resourceName: batch.name,
    changes: { before: { status: batch.status }, after: { status: "cancelled" }, summary: `Pay change batch "${batch.name}" withdrawn` },
  });
  return getPayChangeBatch(batch._id, actor);
}
