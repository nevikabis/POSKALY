import "server-only";

import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { hasPermission } from "@/lib/access/permissions";
import type { LocationScope } from "@/lib/access/scope";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext } from "@/lib/audit";
import {
  approvalNudge,
  claimApprovalSteps,
  decideRefusal,
  escalationTarget,
  leaveApprovalSteps,
  mayApproveOwnRun,
  payChangeApprovalSteps,
  payRunApprovalSteps,
  pendingSince,
  reminderDue,
  type ApprovalDecider,
  type ApprovalSkipReason,
  type ApprovalSubjectFacts,
  type DecideRefusal,
  type ManagerOfRecord,
  type PlannedStep,
  type StepRuleFacts,
} from "@/lib/hr/approvals-rules";
import { notifyApprovalEscalated, notifyApprovalNeeded, notifyApprovalReminder, payRunDeciders } from "@/lib/hr/approval-notices";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { HrFeatureOffError } from "@/lib/hr/hr-switch";
import type { ApprovalRule, ApprovalStatus, ApprovalSubjectKind, PayFrequency, PayType } from "@/lib/hr/hr-values";
import { employeeInScope } from "@/lib/hr/pay-access";
import { isValidId } from "@/lib/ids";
import { getDb, type Db } from "@/lib/pg/client";
import { employees, hrApprovals, hrLeaveRequests, hrLeaveTypes, hrPayChangeBatches, hrPayChanges, locations, payRunLines, payRuns, roles, userExtraRoles, users } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Approvals (docs/HRM2_PLAN.md §4.3, Q4–Q11): the one way a leave request, a
 * pay run, a pay change or an expense claim is approved, step by step, in
 * `hr_approvals`. The rules are pure, in ./approvals-rules.ts.
 *
 *   startApproval      the steps from the subject's kind and Settings → HR, in the subject's own transaction
 *   decideApproval     one step approved, refused or sent back; the last approval calls the subject's own
 *                      service (leave: lib/hr/leave-requests.ts, a pay run: lib/hr/pay-runs.ts), which
 *                      marks the step in its transaction, so the subject and its steps never disagree
 *   closeOpenApprovals the steps still open, cancelled (the subject withdrawn) or passed over (decided
 *                      in one step while the switch is off)
 *   myPendingSteps     what the viewer may decide now: HR → Approvals and the dashboard read it
 *   remindApprovals    a step waiting past the days of Settings → HR reminded once, then sent on once
 *
 * Nobody approves their own leave, claim or pay change, the Owner included;
 * only a pay run has the lone Owner's way through, with a reason (Q9). A
 * viewer kept to some branches sees and decides the steps of their branches'
 * people and pay runs. The activity log never carries an amount.
 *
 * Pay changes and expense claims (Wave 2) start their chains here; their
 * subject services add their branch to `subjectsOf` and the finishers.
 */

type Actor = AccountingActor;
type Viewer = Pick<AccountingViewer, "userId" | "name" | "scope" | "permissions">;
export type ApprovalRow = typeof hrApprovals.$inferSelect;

/** Whether a kind's approval switch is on (HR on, and the kind's own switch). */
export function approvalsOnFor(hr: unknown, kind: ApprovalSubjectKind): boolean {
  const settings = normalizeHrSettings(hr);
  if (!settings.featureEnabled) return false;
  const { payRun, leave, payChange, claim } = settings.approvals;
  switch (kind) {
    case "leave":
      return leave.enabled;
    case "pay_run":
      return payRun.enabled;
    case "pay_change":
      return payChange.enabled;
    case "expense_claim":
      return claim.enabled;
  }
}

const SUBJECT_WORDS: Record<ApprovalSubjectKind, string> = { leave: "leave", pay_run: "pay run", pay_change: "pay change", expense_claim: "expense claim" };

// ---------------------------------------------------------------------------
// Who decides

async function isAdministrator(executor: Executor, userId: string): Promise<boolean> {
  const [row] = await executor
    .select({ one: sql<number>`1` })
    .from(roles)
    .where(
      and(
        eq(roles.slug, "administrator"),
        eq(roles.isSystem, true),
        or(
          sql`${roles._id} = (select ${users.roleId} from ${users} where ${users.id} = ${userId})`,
          sql`exists (select 1 from ${userExtraRoles} where ${userExtraRoles.userId} = ${userId} and ${userExtraRoles.roleId} = ${roles._id})`,
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** The viewer as the rules need them: their HR file, and whether they are the Owner or an Administrator. */
export async function deciderOf(viewer: Pick<Viewer, "userId" | "permissions">, executor: Executor = getDb()): Promise<ApprovalDecider> {
  if (!isValidId(viewer.userId)) return { userId: viewer.userId, employeeId: null, permissions: viewer.permissions, isOwner: false, ownerOrAdmin: false };
  const [[user], file, admin] = await Promise.all([
    executor.select({ isOwner: users.isOwner }).from(users).where(eq(users.id, viewer.userId)).limit(1),
    employeeOfUser(viewer.userId, executor),
    isAdministrator(executor, viewer.userId),
  ]);
  const isOwner = Boolean(user?.isOwner);
  return { userId: viewer.userId, employeeId: file?._id ?? null, permissions: viewer.permissions, isOwner, ownerOrAdmin: isOwner || admin };
}

/**
 * The manager on an employee's file and whether they can decide (Q5, Q6):
 * none, the one who entered the request, no login still active, or their
 * employment ended, and the step is skipped.
 */
export async function managerOfRecord(executor: Executor, employeeId: string, requesterUserId: string | null): Promise<ManagerOfRecord> {
  const manager = alias(employees, "manager");
  const [row] = await executor
    .select({ managerId: employees.managerId, managerStatus: manager.status, managerUserId: manager.userId, userStatus: users.status })
    .from(employees)
    .leftJoin(manager, eq(manager._id, employees.managerId))
    .leftJoin(users, eq(users.id, manager.userId))
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!row?.managerId) return { state: "none", employeeId: null };
  if (row.managerStatus !== "active") return { state: "ended", employeeId: row.managerId };
  if (!row.managerUserId || row.userStatus !== USER_ACCOUNT_STATUS.ACTIVE) return { state: "no_login", employeeId: row.managerId };
  if (requesterUserId && row.managerUserId === requesterUserId) return { state: "self", employeeId: row.managerId };
  return { state: "ok", employeeId: row.managerId };
}

// ---------------------------------------------------------------------------
// Starting a chain

export type StartSubject =
  | { kind: "leave"; id: string; employeeId: string; days: number; leaveTypeId: string }
  | { kind: "pay_run"; id: string; net: number }
  | { kind: "pay_change"; id: string; employeeId: string }
  | { kind: "expense_claim"; id: string; employeeId: string; amount: number };

export interface ApprovalStarted {
  kind: ApprovalSubjectKind;
  subjectId: string;
  steps: PlannedStep[];
  /** The step now pending; 0 when every step was decided at once. */
  current: number;
}

async function plannedSteps(tx: Tx, subject: StartSubject, hr: HrSettings, requesterUserId: string | null): Promise<PlannedStep[]> {
  switch (subject.kind) {
    case "leave":
      return leaveApprovalSteps(hr.approvals.leave, { manager: await managerOfRecord(tx, subject.employeeId, requesterUserId), days: subject.days, leaveTypeId: subject.leaveTypeId });
    case "pay_run":
      return payRunApprovalSteps(hr.approvals.payRun, { net: subject.net });
    case "pay_change":
      return payChangeApprovalSteps();
    case "expense_claim":
      return claimApprovalSteps(hr.approvals.claim, { manager: await managerOfRecord(tx, subject.employeeId, requesterUserId), amount: subject.amount });
  }
}

/**
 * Starts a subject's chain in the subject's own transaction: the steps it
 * had before (a pay run sent back and sent again) are cancelled, keeping who
 * decided them for the trail. With `decidedBy` the chain is decided at once
 * (leave entered and approved by HR): the manager's step passed over, the
 * others approved by them. Call `announceApprovalStarted` after the commit.
 */
export async function startApproval(
  tx: Tx,
  subject: StartSubject,
  options: { hr: HrSettings; requesterUserId?: string | null; decidedBy?: { userId: string; name: string }; now?: Date },
): Promise<ApprovalStarted> {
  const now = options.now ?? new Date();
  await tx
    .update(hrApprovals)
    .set({ status: "cancelled", remindAt: null, updatedAt: now })
    .where(and(eq(hrApprovals.subjectKind, subject.kind), eq(hrApprovals.subjectId, subject.id), ne(hrApprovals.status, "cancelled")));
  let steps = await plannedSteps(tx, subject, options.hr, options.requesterUserId ?? null);
  const by = options.decidedBy;
  if (by) {
    steps = steps.map((step) =>
      step.status === "skipped"
        ? step
        : step.rule === "manager_of_record"
          ? { ...step, status: "skipped", skipReason: "entered_by_hr" }
          : { ...step, status: "pending" },
    );
  }
  await tx.insert(hrApprovals).values(
    steps.map((step) => {
      const approvedNow = by !== undefined && step.status === "pending";
      return {
        subjectKind: subject.kind,
        subjectId: subject.id,
        step: step.step,
        rule: step.rule,
        permission: step.permission,
        assigneeEmployeeId: step.assigneeEmployeeId,
        status: (approvedNow ? "approved" : step.status) as ApprovalStatus,
        decidedByUserId: approvedNow ? by.userId : null,
        decidedByName: approvedNow ? by.name : null,
        decidedAt: step.status === "skipped" || approvedNow ? now : null,
        skipReason: step.skipReason,
        remindAt: !by && step.status === "pending" ? reminderDue(now, options.hr.approvals.remindAfterDays) : null,
        createdAt: now,
        updatedAt: now,
      };
    }),
  );
  const pending = by ? undefined : steps.find((step) => step.status === "pending");
  return { kind: subject.kind, subjectId: subject.id, steps, current: pending?.step ?? 0 };
}

/** After the commit: the steps passed over go in the activity log, and whoever decides the pending step hears. */
export async function announceApprovalStarted(actor: Pick<Actor, "audit">, started: ApprovalStarted, subjectName: string): Promise<void> {
  const skipped = started.steps.filter((step) => step.status === "skipped");
  for (const step of skipped) {
    await audit(actor.audit, {
      action: "STATUS_CHANGE",
      resource: "hrApproval",
      resourceId: started.subjectId,
      resourceName: subjectName,
      changes: {
        after: { subject: started.kind, step: step.step, status: "skipped", reason: step.skipReason },
        summary: `Approval step ${step.step} of ${started.steps.length} for ${SUBJECT_WORDS[started.kind]} ${subjectName} passed over: ${SKIP_WORDS[step.skipReason ?? "no_manager"]}`,
      },
    });
  }
  if (started.current > 0) {
    const [row] = await getDb()
      .select({ _id: hrApprovals._id })
      .from(hrApprovals)
      .where(and(eq(hrApprovals.subjectKind, started.kind), eq(hrApprovals.subjectId, started.subjectId), eq(hrApprovals.status, "pending")))
      .limit(1);
    if (row) await notifyApprovalNeeded({ approvalId: row._id });
  }
}

const SKIP_WORDS: Record<ApprovalSkipReason, string> = {
  no_manager: "no manager on the file",
  manager_is_requester: "the manager asked for it",
  manager_no_login: "the manager has no login",
  manager_ended: "the manager's employment ended",
  entered_by_hr: "entered and approved by HR",
  approvals_off: "approvals were switched off",
};

/**
 * The steps still open, closed in the subject's transaction: `cancelled`
 * when the subject is withdrawn, `skipped` (approvals off) when it was
 * decided in one step while the switch was off (§4.3).
 */
export async function closeOpenApprovals(tx: Tx, kind: ApprovalSubjectKind, subjectId: string, outcome: "cancelled" | "skipped", now = new Date()): Promise<number> {
  const closed = await tx
    .update(hrApprovals)
    .set(
      outcome === "skipped"
        ? { status: "skipped", skipReason: "approvals_off", decidedAt: now, remindAt: null, updatedAt: now }
        : { status: "cancelled", remindAt: null, updatedAt: now },
    )
    .where(and(eq(hrApprovals.subjectKind, kind), eq(hrApprovals.subjectId, subjectId), inArray(hrApprovals.status, ["waiting", "pending"])))
    .returning({ _id: hrApprovals._id });
  return closed.length;
}

/** The chain as it stands: every step not cancelled, in order. */
async function chainOf(executor: Executor, kind: ApprovalSubjectKind, subjectId: string): Promise<ApprovalRow[]> {
  return executor
    .select()
    .from(hrApprovals)
    .where(and(eq(hrApprovals.subjectKind, kind), eq(hrApprovals.subjectId, subjectId), ne(hrApprovals.status, "cancelled")))
    .orderBy(asc(hrApprovals.step));
}

/** The step a subject waits at, or null when it waits at none. */
export async function pendingStepOf(kind: ApprovalSubjectKind, subjectId: string, executor: Executor = getDb()): Promise<ApprovalRow | null> {
  const [row] = await executor
    .select()
    .from(hrApprovals)
    .where(and(eq(hrApprovals.subjectKind, kind), eq(hrApprovals.subjectId, subjectId), eq(hrApprovals.status, "pending")))
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// The subjects

/** What the approvals need of a subject, read for the viewer's branches. */
export interface ApprovalSubject {
  kind: ApprovalSubjectKind;
  id: string;
  facts: ApprovalSubjectFacts;
  /** The branch whose people decide a permission step; null is every branch. */
  locationId: string | null;
  /** The activity log's name for it: an employee's code and name, or a pay run's number. */
  name: string;
  /** Who asked: the leave's requester, or the pay run's maker. */
  requesterUserIds: string[];
  link: string;
  leave?: { employeeName: string; employeeCode: string; leaveTypeName: string; fromDay: string; toDay: string; days: number; reason: string | null };
  payRun?: { number: string; frequency: PayFrequency; periodStart: string; periodEnd: string; net: number; people: number; locationName: string | null };
  /** W2-A (§4.11): a pay change, its rates for whoever may see pay. */
  payChange?: { employeeName: string; employeeCode: string; effectiveFrom: string; payType: PayType; fromAmount: number; toAmount: number; batchName: string | null; reason: string | null };
  claim?: { number: string; employeeName: string; employeeCode: string; categoryName: string; day: string; amount: number; description: string | null };
}

function runInScope(scope: LocationScope): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.filter(isValidId);
  return ids.length ? and(isNotNull(payRuns.locationId), inArray(payRuns.locationId, ids)) : sql`false`;
}

/** The subjects of some steps, those the scope reaches (another branch's read as not there). */
async function subjectsOf(executor: Executor, kind: ApprovalSubjectKind, ids: readonly string[], scope: LocationScope): Promise<Map<string, ApprovalSubject>> {
  const unique = [...new Set(ids)].filter(isValidId);
  const found = new Map<string, ApprovalSubject>();
  if (unique.length === 0) return found;
  if (kind === "leave") {
    const rows = await executor
      .select({
        id: hrLeaveRequests._id,
        employeeId: hrLeaveRequests.employeeId,
        employeeName: employees.name,
        employeeCode: employees.code,
        homeLocationId: employees.homeLocationId,
        leaveTypeName: hrLeaveTypes.name,
        fromDay: hrLeaveRequests.fromDay,
        toDay: hrLeaveRequests.toDay,
        days: hrLeaveRequests.days,
        reason: hrLeaveRequests.reason,
        requestedByUserId: hrLeaveRequests.requestedByUserId,
      })
      .from(hrLeaveRequests)
      .innerJoin(employees, eq(employees._id, hrLeaveRequests.employeeId))
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(and(inArray(hrLeaveRequests._id, unique), employeeInScope(scope)));
    for (const row of rows) {
      found.set(row.id, {
        kind,
        id: row.id,
        facts: { kind, employeeId: row.employeeId, makerUserIds: [] },
        locationId: row.homeLocationId,
        name: `${row.employeeCode} ${row.employeeName}`,
        requesterUserIds: row.requestedByUserId ? [row.requestedByUserId] : [],
        link: "/hr/leave",
        leave: { employeeName: row.employeeName, employeeCode: row.employeeCode, leaveTypeName: row.leaveTypeName, fromDay: row.fromDay, toDay: row.toDay, days: row.days, reason: row.reason ?? null },
      });
    }
    return found;
  }
  if (kind === "pay_run") {
    const rows = await executor
      .select({
        run: payRuns,
        locationName: locations.name,
        people: sql<number>`(select count(*)::int from ${payRunLines} where ${payRunLines.payRunId} = ${payRuns._id})`,
      })
      .from(payRuns)
      .leftJoin(locations, eq(locations._id, payRuns.locationId))
      .where(and(inArray(payRuns._id, unique), runInScope(scope)));
    for (const { run, locationName, people } of rows) {
      const makers = [run.createdByUserId, run.submittedByUserId].filter((id): id is string => Boolean(id));
      found.set(run._id, {
        kind,
        id: run._id,
        facts: { kind, employeeId: null, makerUserIds: [...new Set(makers)] },
        locationId: run.locationId ?? null,
        name: run.number,
        requesterUserIds: [...new Set(makers)],
        link: `/hr/payroll/${run._id}`,
        payRun: { number: run.number, frequency: run.frequency, periodStart: run.periodStart, periodEnd: run.periodEnd, net: run.net, people: Number(people), locationName: locationName ?? null },
      });
    }
    return found;
  }
  if (kind === "pay_change") {
    const rows = await executor
      .select({ change: hrPayChanges, employeeName: employees.name, employeeCode: employees.code, homeLocationId: employees.homeLocationId, batchName: hrPayChangeBatches.name })
      .from(hrPayChanges)
      .innerJoin(employees, eq(employees._id, hrPayChanges.employeeId))
      .leftJoin(hrPayChangeBatches, eq(hrPayChangeBatches._id, hrPayChanges.batchId))
      .where(and(inArray(hrPayChanges._id, unique), employeeInScope(scope)));
    for (const { change, employeeName, employeeCode, homeLocationId, batchName } of rows) {
      const proposers = change.proposedByUserId ? [change.proposedByUserId] : [];
      found.set(change._id, {
        kind,
        id: change._id,
        // The proposer never decides it (§4.3): ./approvals-rules.ts reads them as the change's makers.
        facts: { kind, employeeId: change.employeeId, makerUserIds: proposers },
        locationId: homeLocationId,
        name: `${employeeCode} ${employeeName}`,
        requesterUserIds: proposers,
        link: "/hr/payroll?tab=pay-changes",
        payChange: {
          employeeName,
          employeeCode,
          effectiveFrom: change.effectiveFrom,
          payType: change.payType,
          fromAmount: change.fromAmount,
          toAmount: change.toAmount,
          batchName: batchName ?? null,
          reason: change.reason ?? null,
        },
      });
    }
    return found;
  }
  if (kind === "expense_claim") {
    const { claimSubjects } = await import("@/lib/hr/expense-claims");
    for (const row of await claimSubjects(executor, unique, scope)) {
      found.set(row.id, {
        kind,
        id: row.id,
        facts: { kind, employeeId: row.employeeId, makerUserIds: [] },
        locationId: row.homeLocationId,
        name: `${row.number} ${row.employeeName}`,
        requesterUserIds: [row.submittedByUserId, row.employeeUserId].filter((id): id is string => Boolean(id)),
        link: "/hr/claims",
        claim: { number: row.number, employeeName: row.employeeName, employeeCode: row.employeeCode, categoryName: row.categoryName, day: row.day, amount: row.amount, description: row.description ?? null },
      });
    }
    return found;
  }
  return found;
}

export async function approvalSubject(kind: ApprovalSubjectKind, id: string, scope: LocationScope, executor: Executor = getDb()): Promise<ApprovalSubject | null> {
  return (await subjectsOf(executor, kind, [id], scope)).get(id) ?? null;
}

// ---------------------------------------------------------------------------
// May this person decide

const factsOf = (row: Pick<ApprovalRow, "rule" | "permission" | "assigneeEmployeeId">): StepRuleFacts => ({ rule: row.rule, permission: row.permission, assigneeEmployeeId: row.assigneeEmployeeId });

/** The step after this one still to come, if any. */
function nextOf(chain: readonly ApprovalRow[], row: ApprovalRow): ApprovalRow | null {
  return chain.find((step) => step.step > row.step && (step.status === "waiting" || step.status === "pending")) ?? null;
}

function refusalFor(row: ApprovalRow, chain: readonly ApprovalRow[], subject: ApprovalSubject, who: ApprovalDecider, hr: HrSettings, options: { separateApprover?: boolean } = {}): DecideRefusal | null {
  const next = nextOf(chain, row);
  return decideRefusal(
    { ...factsOf(row), escalated: row.escalatedAt !== null },
    escalationTarget(subject.kind, factsOf(row), next ? factsOf(next) : null),
    subject.facts,
    who,
    { separateApprover: options.separateApprover ?? hr.approvals.payRun.separateApprover },
  );
}

/** Q9: the people other than the run's makers who could approve it. */
async function othersWhoCanApprove(subject: ApprovalSubject, who: ApprovalDecider): Promise<number> {
  const deciders = await payRunDeciders(subject.locationId);
  return deciders.filter((userId) => userId !== who.userId && !subject.facts.makerUserIds.includes(userId)).length;
}

/** How a viewer stands to a subject's chain: the step it waits at, and whether they may decide it. */
export interface ApprovalState {
  current: { id: string; step: number; steps: number; rule: ApprovalRule; permission: string | null; assigneeName: string | null; escalated: boolean } | null;
  canDecide: boolean;
  refusal: DecideRefusal | null;
  /** Q9: the lone Owner approving their own run, with a reason. */
  selfApproval: boolean;
}

async function assigneeNames(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}

export async function approvalStateFor(kind: ApprovalSubjectKind, subjectId: string, viewer: Viewer): Promise<ApprovalState | null> {
  const chain = await chainOf(getDb(), kind, subjectId);
  if (chain.length === 0) return null;
  const row = chain.find((step) => step.status === "pending");
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  // With the switch off since, a step left open is decided in one step as before (§4.3): it waits for nobody.
  if (!row || !approvalsOnFor(hr, kind)) return { current: null, canDecide: false, refusal: null, selfApproval: false };
  const subject = await approvalSubject(kind, subjectId, viewer.scope);
  const names = await assigneeNames([row.assigneeEmployeeId]);
  const current = {
    id: row._id,
    step: row.step,
    steps: chain.length,
    rule: row.rule,
    permission: row.permission,
    assigneeName: row.assigneeEmployeeId ? (names.get(row.assigneeEmployeeId) ?? null) : null,
    escalated: row.escalatedAt !== null,
  };
  if (!subject) return { current, canDecide: false, refusal: "not_yours", selfApproval: false };
  const who = await deciderOf(viewer);
  const refusal = refusalFor(row, chain, subject, who, hr);
  const selfApproval = kind === "pay_run" && mayApproveOwnRun({ refusal, isOwner: who.isOwner, othersWhoCanApprove: refusal === "maker" && who.isOwner ? await othersWhoCanApprove(subject, who) : 1 });
  return { current, canDecide: refusal === null || selfApproval, refusal, selfApproval };
}

// ---------------------------------------------------------------------------
// Deciding a step

export const APPROVAL_DECISIONS = ["approve", "reject", "return"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export interface ApprovalDecisionInput {
  decision: ApprovalDecision;
  note?: string | null;
  /** Q9: why the lone Owner approves a pay run they made. */
  selfApprovalReason?: string | null;
  /** Leave: the shifts in it to cancel on the last approval (P21). */
  cancelShiftIds?: readonly string[];
}

export interface ApprovalOutcome {
  subjectKind: ApprovalSubjectKind;
  subjectId: string;
  /** `advanced`: on to the next step; the others: the subject itself was decided. */
  result: "advanced" | "approved" | "rejected" | "returned";
}

/** What a finished chain hands its subject's service: run inside its transaction, it marks the steps. */
export type MarkSteps = (tx: Tx) => Promise<void>;

const REFUSAL_MESSAGES: Record<DecideRefusal, string> = {
  own: "Nobody approves their own request",
  maker: "Whoever made this pay run cannot approve it; someone else does",
  not_yours: "This step is someone else's to decide",
};

function refuse(refusal: DecideRefusal): never {
  const error = new AuthorizationError(REFUSAL_MESSAGES[refusal]);
  error.code = refusal === "own" ? "APPROVAL_OWN" : refusal === "maker" ? "APPROVAL_MAKER" : "APPROVAL_NOT_YOURS";
  throw error;
}

function staleStep(): ApiError {
  return new ApiError("This approval changed meanwhile; open it again", 409, "APPROVAL_CHANGED");
}

/** Marks steps decided, each only while still open; anything else changed meanwhile. */
async function markSteps(tx: Tx, rows: readonly ApprovalRow[], status: "approved" | "rejected" | "returned", actor: Pick<Actor, "userId" | "name">, note: string | null, now: Date): Promise<void> {
  if (rows.length === 0) return;
  const marked = await tx
    .update(hrApprovals)
    .set({ status, decidedByUserId: actor.userId, decidedByName: actor.name, decidedAt: now, note, remindAt: null, updatedAt: now })
    .where(and(inArray(hrApprovals._id, rows.map((row) => row._id)), inArray(hrApprovals.status, ["pending", "waiting"])))
    .returning({ _id: hrApprovals._id });
  if (marked.length !== rows.length) throw staleStep();
}

const trimmed = (value: string | null | undefined, max = 500) => {
  const text = String(value ?? "").trim().slice(0, max);
  return text || null;
};

/**
 * One step decided (§4.3). Approving also approves the steps right after it
 * that the same person may decide (an HR manager who is the team's manager
 * too decides both at once). The last approval, a refusal and a pay run sent
 * back go through the subject's own service, which marks the steps inside its
 * transaction; an approval in between moves the chain on and tells whoever
 * decides next.
 */
export async function decideApproval(id: string, input: ApprovalDecisionInput, actor: Actor, now = new Date()): Promise<ApprovalOutcome> {
  if (!isValidId(id)) throw new NotFoundError("Approval");
  const [row] = await getDb().select().from(hrApprovals).where(eq(hrApprovals._id, id)).limit(1);
  if (!row) throw new NotFoundError("Approval");
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  if (!approvalsOnFor(hr, row.subjectKind)) throw new HrFeatureOffError("approvals");
  const subject = await approvalSubject(row.subjectKind, row.subjectId, actor.scope);
  if (!subject) throw new NotFoundError("Approval");
  if (row.status !== "pending") throw new ApiError("This step was already decided", 409, "APPROVAL_NOT_PENDING");

  const chain = await chainOf(getDb(), row.subjectKind, row.subjectId);
  const who = await deciderOf(actor);
  const refusal = refusalFor(row, chain, subject, who, hr);
  const note = trimmed(input.note);
  let selfApprovedReason: string | null = null;
  if (refusal) {
    const lone = input.decision === "approve" && subject.kind === "pay_run" && refusal === "maker" && who.isOwner && mayApproveOwnRun({ refusal, isOwner: true, othersWhoCanApprove: await othersWhoCanApprove(subject, who) });
    if (!lone) refuse(refusal);
    selfApprovedReason = trimmed(input.selfApprovalReason);
    if (!selfApprovedReason) throw new ApiError("You made this pay run and nobody else can approve it: say why you approve it yourself", 409, "SELF_APPROVAL_REASON_NEEDED");
  }

  if (input.decision !== "approve") {
    // A pay run only goes back; a claim goes back or is refused (§4.3).
    const result = subject.kind === "pay_run" || (subject.kind === "expense_claim" && input.decision === "return") ? "returned" : "rejected";
    if (result === "returned" && !note) throw new ValidationError({ note: ["Say why it goes back"] });
    const rest = chain.filter((step) => step._id !== row._id && step.status === "waiting");
    const mark: MarkSteps = async (tx) => {
      await markSteps(tx, [row], result, actor, note, now);
      if (rest.length) {
        await tx.update(hrApprovals).set({ status: "cancelled", updatedAt: now }).where(and(inArray(hrApprovals._id, rest.map((step) => step._id)), eq(hrApprovals.status, "waiting")));
      }
    };
    await finishSubject(subject, result, { note, cancelShiftIds: [], selfApprovedReason: null }, actor, mark);
    await auditDecision(actor, row, chain.length, subject, result, note, null);
    return { subjectKind: subject.kind, subjectId: subject.id, result };
  }

  // This step, and the ones right after it this person may decide as well.
  const run: ApprovalRow[] = [row];
  for (const step of chain.filter((entry) => entry.step > row.step && entry.status === "waiting")) {
    const again = refusalFor({ ...step, escalatedAt: null }, chain, subject, who, hr, selfApprovedReason ? { separateApprover: false } : {});
    if (again) break;
    run.push(step);
  }
  const next = chain.find((step) => step.step > run.at(-1)!.step && step.status === "waiting") ?? null;

  if (!next) {
    const mark: MarkSteps = (tx) => markSteps(tx, run, "approved", actor, note, now);
    await finishSubject(subject, "approved", { note, cancelShiftIds: input.cancelShiftIds ?? [], selfApprovedReason }, actor, mark);
    for (const step of run) await auditDecision(actor, step, chain.length, subject, "approved", note, selfApprovedReason);
    return { subjectKind: subject.kind, subjectId: subject.id, result: "approved" };
  }

  await withTransaction("hr.approval.decide", async (tx) => {
    await markSteps(tx, run, "approved", actor, note, now);
    const [moved] = await tx
      .update(hrApprovals)
      .set({ status: "pending", remindAt: reminderDue(now, hr.approvals.remindAfterDays), updatedAt: now })
      .where(and(eq(hrApprovals._id, next._id), eq(hrApprovals.status, "waiting")))
      .returning({ _id: hrApprovals._id });
    if (!moved) throw staleStep();
    if (subject.kind === "leave") {
      const { setLeaveApprovalStep } = await import("@/lib/hr/leave-requests");
      await setLeaveApprovalStep(tx, subject.id, next.step, chain.length);
    }
  });
  for (const step of run) await auditDecision(actor, step, chain.length, subject, "approved", note, selfApprovedReason);
  await notifyApprovalNeeded({ approvalId: next._id });
  return { subjectKind: subject.kind, subjectId: subject.id, result: "advanced" };
}

/** The subject's own service finishes it, marking the steps in its transaction. */
async function finishSubject(
  subject: ApprovalSubject,
  result: "approved" | "rejected" | "returned",
  input: { note: string | null; cancelShiftIds: readonly string[]; selfApprovedReason: string | null },
  actor: Actor,
  mark: MarkSteps,
): Promise<void> {
  if (subject.kind === "leave") {
    const leave = await import("@/lib/hr/leave-requests");
    if (result === "approved") await leave.finishLeaveApproval(subject.id, { note: input.note, cancelShiftIds: [...input.cancelShiftIds] }, actor, mark);
    else await leave.finishLeaveRejection(subject.id, { note: input.note }, actor, mark);
    return;
  }
  if (subject.kind === "pay_run") {
    const runs = await import("@/lib/hr/pay-runs");
    if (result === "approved") await runs.finishPayRunApproval(subject.id, { selfApprovedReason: input.selfApprovedReason }, actor, mark);
    else await runs.finishPayRunReturn(subject.id, { note: input.note ?? "" }, actor, mark);
    return;
  }
  if (subject.kind === "pay_change") {
    const changes = await import("@/lib/hr/pay-changes");
    if (result === "approved") await changes.finishPayChangeApproval(subject.id, { note: input.note }, actor, mark);
    else await changes.finishPayChangeRejection(subject.id, { note: input.note }, actor, mark);
    return;
  }
  if (subject.kind === "expense_claim") {
    const claims = await import("@/lib/hr/expense-claims");
    if (result === "approved") await claims.finishClaimApproval(subject.id, { note: input.note }, actor, mark);
    else if (result === "returned") await claims.finishClaimReturn(subject.id, { note: input.note ?? "" }, actor, mark);
    else await claims.finishClaimRejection(subject.id, { note: input.note }, actor, mark);
    return;
  }
  throw new ConflictError(`Approving a ${SUBJECT_WORDS[subject.kind]} is not available yet`);
}

async function auditDecision(actor: Actor, row: ApprovalRow, steps: number, subject: ApprovalSubject, result: "approved" | "rejected" | "returned", note: string | null, selfApprovedReason: string | null): Promise<void> {
  const words = result === "approved" ? (selfApprovedReason ? "approved by its own maker" : "approved") : result === "returned" ? "sent back" : "refused";
  await audit(actor.audit, {
    action: result === "approved" ? "APPROVAL" : result === "rejected" ? "REJECTION" : "STATUS_CHANGE",
    resource: "hrApproval",
    resourceId: row._id,
    resourceName: subject.name,
    changes: {
      before: { status: row.status },
      after: { subject: subject.kind, step: row.step, status: result, ...(note ? { note } : {}), ...(selfApprovedReason ? { selfApproved: true, reason: selfApprovedReason } : {}) },
      summary: `Approval step ${row.step} of ${steps} for ${SUBJECT_WORDS[subject.kind]} ${subject.name} ${words}${selfApprovedReason ? ` (self-approved: ${selfApprovedReason})` : ""}`,
    },
  });
}

// ---------------------------------------------------------------------------
// What waits for the viewer

export interface PendingApproval {
  id: string;
  subjectKind: ApprovalSubjectKind;
  subjectId: string;
  step: number;
  steps: number;
  rule: ApprovalRule;
  escalated: boolean;
  /** When the step became pending. */
  since: string;
  /** Q9: the lone Owner may approve it only with a reason. */
  selfApproval: boolean;
  link: string;
  leave?: ApprovalSubject["leave"];
  payRun?: ApprovalSubject["payRun"];
  payChange?: ApprovalSubject["payChange"];
  claim?: ApprovalSubject["claim"];
}

/**
 * The steps the viewer may decide now (Q29), oldest first: HR → Approvals and
 * the dashboard's "My approvals" read this one function. Only the kinds
 * whose switch is on; only the subjects in the viewer's branches; a pay run's
 * net only to someone who may see pay.
 */
export async function myPendingSteps(viewer: Viewer, options: { limit?: number } = {}): Promise<PendingApproval[]> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const kinds = (["leave", "pay_run", "pay_change", "expense_claim"] as const).filter((kind) => approvalsOnFor(hr, kind));
  if (kinds.length === 0) return [];
  const db = getDb();
  const pending = await db
    .select()
    .from(hrApprovals)
    .where(and(eq(hrApprovals.status, "pending"), inArray(hrApprovals.subjectKind, kinds)))
    .orderBy(asc(hrApprovals.createdAt));
  if (pending.length === 0) return [];
  const who = await deciderOf(viewer);
  const chains = await db
    .select()
    .from(hrApprovals)
    .where(and(inArray(hrApprovals.subjectId, [...new Set(pending.map((row) => row.subjectId))]), ne(hrApprovals.status, "cancelled")))
    .orderBy(asc(hrApprovals.step));
  const subjects = new Map<string, ApprovalSubject>();
  for (const kind of kinds) {
    const ids = pending.filter((row) => row.subjectKind === kind).map((row) => row.subjectId);
    for (const [id, subject] of await subjectsOf(db, kind, ids, viewer.scope)) subjects.set(`${kind}:${id}`, subject);
  }
  const seesPay = hasPermission(viewer.permissions, "hr.view_pay");
  const items: PendingApproval[] = [];
  for (const row of pending) {
    const subject = subjects.get(`${row.subjectKind}:${row.subjectId}`);
    if (!subject) continue;
    const chain = chains.filter((step) => step.subjectKind === row.subjectKind && step.subjectId === row.subjectId);
    const refusal = refusalFor(row, chain, subject, who, hr);
    let selfApproval = false;
    if (refusal) {
      if (!(subject.kind === "pay_run" && refusal === "maker" && who.isOwner)) continue;
      if (!mayApproveOwnRun({ refusal, isOwner: true, othersWhoCanApprove: await othersWhoCanApprove(subject, who) })) continue;
      selfApproval = true;
    }
    items.push({
      id: row._id,
      subjectKind: row.subjectKind,
      subjectId: row.subjectId,
      step: row.step,
      steps: chain.length,
      rule: row.rule,
      escalated: row.escalatedAt !== null,
      since: pendingSince(row, chain.filter((step) => step.step < row.step)).toISOString(),
      selfApproval,
      link: subject.link,
      leave: subject.leave,
      claim: subject.claim,
      payRun: subject.payRun ? { ...subject.payRun, net: seesPay || who.ownerOrAdmin ? subject.payRun.net : 0 } : undefined,
      payChange: subject.payChange ? { ...subject.payChange, ...(seesPay || who.ownerOrAdmin ? {} : { fromAmount: 0, toAmount: 0 }) } : undefined,
    });
    if (options.limit && items.length >= options.limit) break;
  }
  return items;
}

/** How many steps wait for the viewer, for a count beside a short list. */
export async function myPendingCount(viewer: Viewer): Promise<number> {
  return (await myPendingSteps(viewer)).length;
}

// ---------------------------------------------------------------------------
// The trail

export interface ApprovalTrailStep {
  id: string;
  step: number;
  rule: ApprovalRule;
  permission: string | null;
  assigneeName: string | null;
  status: ApprovalStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  skipReason: string | null;
  escalated: boolean;
}

export interface ApprovalTrail {
  steps: ApprovalTrailStep[];
  /** Steps of an earlier round (a pay run sent back and sent again): the decisions only. */
  earlier: ApprovalTrailStep[];
  state: ApprovalState | null;
}

/**
 * Every step of a subject and who decided each, with the rounds before it
 * was sent again. A pay run's trail needs `hr.view_pay`; a leave request's,
 * the person in the viewer's branches.
 */
export async function approvalTrail(kind: ApprovalSubjectKind, subjectId: string, viewer: Viewer): Promise<ApprovalTrail> {
  if (kind === "pay_run" && !hasPermission(viewer.permissions, "hr.view_pay")) throw new AuthorizationError("You cannot see pay runs");
  if (kind === "pay_change" && !hasPermission(viewer.permissions, "hr.view_pay")) throw new AuthorizationError("You cannot see pay");
  if (!(await approvalSubject(kind, subjectId, viewer.scope))) throw new NotFoundError("Approval");
  const rows = await getDb()
    .select()
    .from(hrApprovals)
    .where(and(eq(hrApprovals.subjectKind, kind), eq(hrApprovals.subjectId, subjectId)))
    .orderBy(asc(hrApprovals.createdAt), asc(hrApprovals.step));
  const names = await assigneeNames(rows.map((row) => row.assigneeEmployeeId));
  const view = (row: ApprovalRow): ApprovalTrailStep => ({
    id: row._id,
    step: row.step,
    rule: row.rule,
    permission: row.permission,
    assigneeName: row.assigneeEmployeeId ? (names.get(row.assigneeEmployeeId) ?? null) : null,
    status: row.status,
    decidedBy: row.decidedByName ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    note: row.note ?? null,
    skipReason: row.skipReason ?? null,
    escalated: row.escalatedAt !== null,
  });
  return {
    steps: rows.filter((row) => row.status !== "cancelled").map(view),
    earlier: rows.filter((row) => row.status === "cancelled" && row.decidedAt !== null).map(view),
    state: await approvalStateFor(kind, subjectId, viewer),
  };
}

// ---------------------------------------------------------------------------
// A pay run's own line (Q11)

/** Q11: while pay runs need a second person, nobody changes the lines of their own pay. */
export async function assertNotOwnLine(actor: Pick<Viewer, "userId">, employeeIds: readonly string[], hr: HrSettings): Promise<void> {
  if (!approvalsOnFor(hr, "pay_run") || !hr.approvals.payRun.noOwnLine) return;
  const mine = await employeeOfUser(actor.userId);
  if (mine && employeeIds.includes(mine._id)) {
    const error = new AuthorizationError("You cannot change the lines of your own pay");
    error.code = "PAY_RUN_OWN_LINE";
    throw error;
  }
}

/** The kind of an approval step, or null: the decide route keeps a demo's books as they are. */
export async function approvalKindOf(id: string): Promise<ApprovalSubjectKind | null> {
  if (!isValidId(id)) return null;
  const [row] = await getDb().select({ kind: hrApprovals.subjectKind }).from(hrApprovals).where(eq(hrApprovals._id, id)).limit(1);
  return row?.kind ?? null;
}

/** What Settings → HR → Approvals shows: the leave types for the "these types" rule, and whether anyone but an Owner may approve a pay run (Q9). */
export async function approvalSetup(): Promise<{ leaveTypes: { id: string; name: string }[]; payRunApproversBesideOwner: number }> {
  const [types, deciders, owners] = await Promise.all([
    getDb().select({ id: hrLeaveTypes._id, name: hrLeaveTypes.name }).from(hrLeaveTypes).orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt)),
    payRunDeciders(null),
    getDb().select({ id: users.id }).from(users).where(eq(users.isOwner, true)),
  ]);
  const ownerIds = new Set(owners.map((owner) => owner.id));
  return { leaveTypes: types, payRunApproversBesideOwner: deciders.filter((id) => !ownerIds.has(id)).length };
}

// ---------------------------------------------------------------------------
// Reminders and sending on (Q7), from the notices job every hour

/**
 * Each pending step waiting past Settings → HR's days is reminded once
 * (`remind_at`, cleared once sent), and sent on once (`escalated_at`) to the
 * next step's people, or HR, or the Owner. Claimed by a guarded update first,
 * so two runs at once never tell anyone twice. Returns how many were told.
 */
export async function remindApprovals(context: { now: Date; hr: HrSettings; db: Db }): Promise<number> {
  const { now, hr, db } = context;
  const kinds = (["leave", "pay_run", "pay_change", "expense_claim"] as const).filter((kind) => approvalsOnFor(hr, kind));
  if (kinds.length === 0) return 0;
  // A step sent on has had both: nothing more is owed on it.
  const rows = await db.select().from(hrApprovals).where(and(eq(hrApprovals.status, "pending"), inArray(hrApprovals.subjectKind, kinds), isNull(hrApprovals.escalatedAt)));
  if (rows.length === 0) return 0;
  const chains = await db
    .select()
    .from(hrApprovals)
    .where(and(inArray(hrApprovals.subjectId, [...new Set(rows.map((row) => row.subjectId))]), ne(hrApprovals.status, "cancelled")))
    .orderBy(asc(hrApprovals.step));
  const system = createSystemAuditContext();
  let told = 0;
  for (const row of rows) {
    const chain = chains.filter((step) => step.subjectKind === row.subjectKind && step.subjectId === row.subjectId);
    const since = pendingSince(row, chain.filter((step) => step.step < row.step));
    const next = nextOf(chain, row);
    const target = escalationTarget(row.subjectKind, factsOf(row), next ? factsOf(next) : null);
    const nudge = approvalNudge({ remindAt: row.remindAt, escalatedAt: row.escalatedAt, canEscalate: target !== null }, since, now, hr.approvals);
    if (nudge === "escalate" && target) {
      const [claimed] = await db
        .update(hrApprovals)
        .set({ escalatedAt: now, remindAt: null, updatedAt: now })
        .where(and(eq(hrApprovals._id, row._id), eq(hrApprovals.status, "pending"), isNull(hrApprovals.escalatedAt)))
        .returning({ _id: hrApprovals._id });
      if (!claimed) continue;
      await notifyApprovalEscalated({ approvalId: row._id, target, days: hr.approvals.escalateAfterDays });
      await audit(system, {
        action: "STATUS_CHANGE",
        resource: "hrApproval",
        resourceId: row._id,
        resourceName: `${SUBJECT_WORDS[row.subjectKind]} ${row.subjectId}`,
        changes: { after: { subject: row.subjectKind, step: row.step, escalated: true }, summary: `Approval step ${row.step} of a ${SUBJECT_WORDS[row.subjectKind]} sent on after ${hr.approvals.escalateAfterDays} days waiting` },
      });
      told += 1;
    } else if (nudge === "remind") {
      const [claimed] = await db
        .update(hrApprovals)
        .set({ remindAt: null, updatedAt: now })
        .where(and(eq(hrApprovals._id, row._id), eq(hrApprovals.status, "pending"), isNotNull(hrApprovals.remindAt)))
        .returning({ _id: hrApprovals._id });
      if (!claimed) continue;
      await notifyApprovalReminder({ approvalId: row._id });
      await audit(system, {
        action: "STATUS_CHANGE",
        resource: "hrApproval",
        resourceId: row._id,
        resourceName: `${SUBJECT_WORDS[row.subjectKind]} ${row.subjectId}`,
        changes: { after: { subject: row.subjectKind, step: row.step, reminded: true }, summary: `Reminder sent for approval step ${row.step} of a ${SUBJECT_WORDS[row.subjectKind]}` },
      });
      told += 1;
    }
  }
  return told;
}
