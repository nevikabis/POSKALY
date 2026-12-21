import type { ExpenseClaimPayVia, ExpenseClaimStatus } from "@/lib/hr/hr-values";
import type { HrClaimPayVia } from "@/lib/settings/sections/hr";

/**
 * The rules of an expense claim (docs/HRM2_PLAN.md §4.18, Q26), as pure
 * functions: what a claim may do in each status, the limit per claim, and how
 * it may be paid back. lib/hr/expense-claims.ts reads and writes by them.
 *
 *   draft     ── submit ──▶ pending ── approved (one or two steps) ──▶ approved ── paid back ──▶ paid
 *     ▲                       │ │                                         │                       │
 *     └──── sent back ────────┘ └── refused ──▶ rejected                  │                       │
 *   draft, pending, approved ── cancelled ──▶ cancelled                    ◀── expense voided ─────┘
 *
 * Paid back once only: a `reimbursement` one-off the next regular pay run
 * takes (paid when that run is approved, approved again when it is voided),
 * or an expense through the expense service (approved again when the expense
 * is voided). The two never both (`hr_expense_claims_paid_once_check`).
 */

/** Statuses a claim may still be cancelled in: anything not paid or closed. */
export const CLAIM_CANCELLABLE: ReadonlySet<ExpenseClaimStatus> = new Set(["draft", "pending", "approved"]);

/** Whether a claim's day, category, amount, words and receipt may still change. */
export function claimEditable(status: ExpenseClaimStatus): boolean {
  return status === "draft";
}

/** The ways a claim may be paid back under Settings → HR → Expense claims. */
export function payBackWays(setting: HrClaimPayVia): ExpenseClaimPayVia[] {
  return setting === "either" ? ["pay_run", "direct"] : [setting];
}

/** With "next pay run" the only way, approving a claim puts it on the next run at once. */
export function paysOnApproval(setting: HrClaimPayVia): boolean {
  return setting === "pay_run";
}

/** Why an amount is refused: nothing, or above the limit per claim (null: no limit). */
export function claimAmountProblem(amount: number, maxPerClaim: number | null): "not_positive" | "over_limit" | null {
  if (!(amount > 0)) return "not_positive";
  if (maxPerClaim !== null && amount > maxPerClaim) return "over_limit";
  return null;
}

/** A claim is for money already spent: never a day after today. */
export function claimDayProblem(day: string, today: string): "future" | null {
  return day > today ? "future" : null;
}

/** What waits on an approved claim: nothing paid yet and no one-off still open, or on its way through a pay run. */
export function awaitingPayBack(claim: { status: ExpenseClaimStatus; oneOffId: string | null; expenseId: string | null }): boolean {
  return claim.status === "approved" && claim.oneOffId === null && claim.expenseId === null;
}

/** What the person who made a claim may do with it. */
export interface ClaimOwnerActions {
  edit: boolean;
  submit: boolean;
  cancel: boolean;
}

export function ownerActions(claim: { status: ExpenseClaimStatus; oneOffApplied: boolean }): ClaimOwnerActions {
  return {
    edit: claimEditable(claim.status),
    submit: claim.status === "draft",
    cancel: CLAIM_CANCELLABLE.has(claim.status) && !claim.oneOffApplied,
  };
}
