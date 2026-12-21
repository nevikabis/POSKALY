import { hasPermission } from "@/lib/access/permissions";
import type { ApprovalRule, ApprovalStatus, ApprovalSubjectKind } from "@/lib/hr/hr-values";
import type { HrApprovalSettings } from "@/lib/settings/sections/hr";

/**
 * The rules of an approval (docs/HRM2_PLAN.md §4.3, Q4–Q11), as pure
 * functions: which steps a subject takes, who may decide a step, and when a
 * step waiting too long is reminded or sent on. lib/hr/approvals.ts reads and
 * writes `hr_approvals` by them; the tests check them without a database.
 *
 *   leave          [the manager on the file] → [hr.manage_leave, when the rule asks]
 *   pay run        [hr.approve_payroll, the maker left out] → [Owner or Administrator, above the limit]
 *   pay change     [hr.approve_pay_change, the proposer left out]
 *   expense claim  [the manager on the file] → [hr.approve_claims, above the limit]
 *
 * A manager step nobody can take (no manager, the manager asks for it, no
 * login, employment ended) is skipped with its reason and the next step is
 * always there (Q6), so nothing waits on nobody.
 */

export const LEAVE_APPROVE_PERMISSION = "hr.manage_leave";
export const PAY_RUN_APPROVE_PERMISSION = "hr.approve_payroll";
export const PAY_CHANGE_APPROVE_PERMISSION = "hr.approve_pay_change";
export const CLAIM_APPROVE_PERMISSION = "hr.approve_claims";

/** Why a step was passed over (Q6), or closed without a decision. */
export const APPROVAL_SKIP_REASONS = ["no_manager", "manager_is_requester", "manager_no_login", "manager_ended", "entered_by_hr", "approvals_off"] as const;
export type ApprovalSkipReason = (typeof APPROVAL_SKIP_REASONS)[number];

/** The manager on someone's file (`employees.manager_id`), and whether they can decide (Q5, Q6). */
export type ManagerOfRecord =
  | { state: "ok"; employeeId: string }
  | { state: "none" | "self" | "no_login" | "ended"; employeeId: string | null };

const MANAGER_SKIP: Record<Exclude<ManagerOfRecord["state"], "ok">, ApprovalSkipReason> = {
  none: "no_manager",
  self: "manager_is_requester",
  no_login: "manager_no_login",
  ended: "manager_ended",
};

/** One step as a chain starts it. */
export interface PlannedStep {
  step: number;
  rule: ApprovalRule;
  permission: string | null;
  assigneeEmployeeId: string | null;
  status: Extract<ApprovalStatus, "pending" | "waiting" | "skipped">;
  skipReason: ApprovalSkipReason | null;
}

type Draft = Omit<PlannedStep, "step" | "status"> & { skipped?: boolean };

/** Numbers the steps and makes the first one not skipped pending, the rest waiting. */
function settle(drafts: readonly Draft[]): PlannedStep[] {
  let pendingSet = false;
  return drafts.map((draft, index) => {
    const status: PlannedStep["status"] = draft.skipped ? "skipped" : pendingSet ? "waiting" : "pending";
    if (status === "pending") pendingSet = true;
    return { step: index + 1, rule: draft.rule, permission: draft.permission, assigneeEmployeeId: draft.assigneeEmployeeId, status, skipReason: draft.skipReason };
  });
}

/** The manager's step: theirs when they can take it, else skipped with the reason. */
function managerStep(manager: ManagerOfRecord): Draft {
  return manager.state === "ok"
    ? { rule: "manager_of_record", permission: null, assigneeEmployeeId: manager.employeeId, skipReason: null }
    : { rule: "manager_of_record", permission: null, assigneeEmployeeId: manager.employeeId, skipReason: MANAGER_SKIP[manager.state], skipped: true };
}

const permissionStep = (permission: string): Draft => ({ rule: "permission", permission, assigneeEmployeeId: null, skipReason: null });
const ownerStep = (): Draft => ({ rule: "owner", permission: null, assigneeEmployeeId: null, skipReason: null });

/** Whether leave of this many days and this type takes HR's step after the manager's. */
export function leaveNeedsSecondStep(rules: HrApprovalSettings["leave"], input: { days: number; leaveTypeId: string }): boolean {
  switch (rules.secondStep) {
    case "always":
      return true;
    case "over_days":
      return input.days > rules.overDays;
    case "types":
      return rules.typeIds.includes(input.leaveTypeId);
    case "never":
      return false;
  }
}

export function leaveApprovalSteps(rules: HrApprovalSettings["leave"], input: { manager: ManagerOfRecord; days: number; leaveTypeId: string }): PlannedStep[] {
  const drafts: Draft[] = [];
  if (rules.managerStep) drafts.push(managerStep(input.manager));
  const managerDecides = drafts.some((draft) => !draft.skipped);
  // Q6: with no manager to decide, HR's step is always there.
  if (!managerDecides || leaveNeedsSecondStep(rules, input)) drafts.push(permissionStep(LEAVE_APPROVE_PERMISSION));
  return settle(drafts);
}

export function payRunApprovalSteps(rules: HrApprovalSettings["payRun"], input: { net: number }): PlannedStep[] {
  const drafts: Draft[] = [permissionStep(PAY_RUN_APPROVE_PERMISSION)];
  // Q10: above the limit the Owner or an Administrator approves as well.
  if (rules.ownerAbove !== null && input.net > rules.ownerAbove) drafts.push(ownerStep());
  return settle(drafts);
}

export function payChangeApprovalSteps(): PlannedStep[] {
  return settle([permissionStep(PAY_CHANGE_APPROVE_PERMISSION)]);
}

export function claimApprovalSteps(rules: HrApprovalSettings["claim"], input: { manager: ManagerOfRecord; amount: number }): PlannedStep[] {
  const drafts: Draft[] = [managerStep(input.manager)];
  const managerDecides = !drafts[0]!.skipped;
  if (!managerDecides || (rules.secondStepAbove !== null && input.amount > rules.secondStepAbove)) drafts.push(permissionStep(CLAIM_APPROVE_PERMISSION));
  return settle(drafts);
}

// ---------------------------------------------------------------------------
// Who may decide

/** Who is deciding: their login, their HR file (if any), what they hold, and whether they are the Owner or an Administrator. */
export interface ApprovalDecider {
  userId: string;
  employeeId: string | null;
  permissions: readonly string[];
  isOwner: boolean;
  ownerOrAdmin: boolean;
}

/** What the rules need of the subject: whose it is, and who made it (a pay run's maker, Q8). */
export interface ApprovalSubjectFacts {
  kind: ApprovalSubjectKind;
  /** The employee the leave, claim or pay change is for; null for a pay run. */
  employeeId: string | null;
  /** Who made it and sent it: never its approver while `separateApprover` is on. */
  makerUserIds: readonly string[];
}

export interface StepRuleFacts {
  rule: ApprovalRule;
  permission: string | null;
  assigneeEmployeeId: string | null;
}

/** Why someone may not decide a step: their own subject, they made the pay run, or the step is someone else's. */
export type DecideRefusal = "own" | "maker" | "not_yours";

function matchesRule(step: StepRuleFacts, who: ApprovalDecider): boolean {
  switch (step.rule) {
    case "manager_of_record":
      return who.employeeId !== null && who.employeeId === step.assigneeEmployeeId;
    case "permission":
      return step.permission !== null && hasPermission(who.permissions, step.permission);
    case "owner":
      return who.ownerOrAdmin;
  }
}

/**
 * Whether `who` may decide a pending step: null when they may. A step sent
 * on (escalated, Q7) may also be decided by the people it was sent to.
 * Nobody decides their own leave, claim or pay change, the Owner included
 * (§4.3); a pay run's maker is refused as `maker`, which the lone Owner may
 * get past with a reason (Q9, `mayApproveOwnRun`).
 */
export function decideRefusal(
  step: StepRuleFacts & { escalated: boolean },
  escalatedTo: StepRuleFacts | null,
  subject: ApprovalSubjectFacts,
  who: ApprovalDecider,
  options: { separateApprover: boolean },
): DecideRefusal | null {
  if (subject.employeeId !== null && who.employeeId === subject.employeeId) return "own";
  // A pay change's proposer never approves it, whatever they hold (§4.3).
  if (subject.kind === "pay_change" && subject.makerUserIds.includes(who.userId)) return "own";
  if (subject.kind === "pay_run" && options.separateApprover && subject.makerUserIds.includes(who.userId)) return "maker";
  if (matchesRule(step, who)) return null;
  if (step.escalated && escalatedTo && matchesRule(escalatedTo, who)) return null;
  return "not_yours";
}

/** Q9: the Owner approves a run they made only when nobody else could, and only with a reason. */
export function mayApproveOwnRun(input: { refusal: DecideRefusal | null; isOwner: boolean; othersWhoCanApprove: number }): boolean {
  return input.refusal === "maker" && input.isOwner && input.othersWhoCanApprove === 0;
}

// ---------------------------------------------------------------------------
// Reminders and sending on (Q7)

/** The fallback a step is sent on to when no step follows it. */
const FALLBACK: Record<ApprovalSubjectKind, StepRuleFacts> = {
  leave: { rule: "permission", permission: LEAVE_APPROVE_PERMISSION, assigneeEmployeeId: null },
  pay_run: { rule: "owner", permission: null, assigneeEmployeeId: null },
  pay_change: { rule: "owner", permission: null, assigneeEmployeeId: null },
  expense_claim: { rule: "permission", permission: CLAIM_APPROVE_PERMISSION, assigneeEmployeeId: null },
};

const sameRule = (a: StepRuleFacts, b: StepRuleFacts) => a.rule === b.rule && a.permission === b.permission && a.assigneeEmployeeId === b.assigneeEmployeeId;

/**
 * Who a step waiting too long is sent on to: the next step's people, or when
 * it is the last, the kind's fallback (HR for leave, the Owner for a pay
 * run), or the Owner when that is the step itself. Null for a step already
 * the Owner's: there is no one above.
 */
export function escalationTarget(kind: ApprovalSubjectKind, step: StepRuleFacts, next: StepRuleFacts | null): StepRuleFacts | null {
  if (step.rule === "owner") return null;
  const target = next ?? FALLBACK[kind];
  if (!sameRule(target, step)) return target;
  return { rule: "owner", permission: null, assigneeEmployeeId: null };
}

const DAY_MS = 86_400_000;

/** When a step became pending: when the chain started, or when the step before it was decided. */
export function pendingSince(row: { createdAt: Date }, earlier: ReadonlyArray<{ decidedAt: Date | null }>): Date {
  return earlier.reduce((latest, step) => (step.decidedAt && step.decidedAt > latest ? step.decidedAt : latest), row.createdAt);
}

/** When a step's reminder is due, from when it became pending. */
export function reminderDue(since: Date, remindAfterDays: number): Date {
  return new Date(since.getTime() + remindAfterDays * DAY_MS);
}

/**
 * What a pending step is owed now, once each: sent on after
 * `escalateAfterDays` (when there is someone to send it to), else reminded
 * once its reminder is due (`remind_at`, cleared once sent).
 */
export function approvalNudge(
  step: { remindAt: Date | null; escalatedAt: Date | null; canEscalate: boolean },
  since: Date,
  now: Date,
  days: { escalateAfterDays: number },
): "escalate" | "remind" | null {
  if (step.canEscalate && !step.escalatedAt && now.getTime() >= since.getTime() + days.escalateAfterDays * DAY_MS) return "escalate";
  if (step.remindAt && now.getTime() >= step.remindAt.getTime()) return "remind";
  return null;
}
