/**
 * BT W2 Wholesale (D-764; docs/business-types/04-wholesale.md "Credit hold"): the pure rules of the credit hold, shared by the
 * till's credit sale, a sales order's confirm and a B2B portal order (credit-hold.ts reads the facts and applies them).
 *
 *   overdue    Settings → POS "Credit hold" on and the customer's oldest open due more than `holdDays` past its due day
 *              (the sale's day plus the customer's payment terms, as the receivables aging dates it).
 *   blacklist  the customer is blacklisted for credit (an `active` block): no credit at all; cash still sells, the till
 *              warns. Counted whether or not the overdue rule is on.
 *
 * A held document goes through only for someone holding `customers.credit_hold_override` who gives a reason (recorded and
 * audited with the document). Runtime-free: no database, no settings.
 */

export const CREDIT_HOLD_OVERRIDE_PERMISSION = "customers.credit_hold_override";

export type CreditHoldKind = "overdue" | "blacklist";

export interface CreditHoldFacts {
  /** Settings → POS "Credit hold" (the overdue rule). */
  enabled: boolean;
  /** Settings → POS "Hold credit after N days overdue". */
  holdDays: number;
  /** The due day of the customer's oldest open due (YYYY-MM-DD); null: nothing open. */
  oldestDueDay: string | null;
  /** The business day today (YYYY-MM-DD). */
  today: string;
  /** The reason of the customer's active credit block; null: not blacklisted. */
  blacklistReason: string | null;
}

export interface CreditHoldVerdict {
  held: boolean;
  kind: CreditHoldKind | null;
  /** Days the oldest due is past its due day (0 when not overdue or nothing is open). */
  daysOverdue: number;
  /** English, for the till and the Activity log. */
  message: string | null;
}

/** Whole days from one business day to another ("2026-01-01" → "2026-04-01" = 90). */
export function daysFrom(fromDay: string, toDay: string): number {
  const at = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
  return Math.round((at(toDay) - at(fromDay)) / 86_400_000);
}

/** Days the oldest due is overdue, never below 0. */
export function daysOverdue(oldestDueDay: string | null, today: string): number {
  if (!oldestDueDay) return 0;
  return Math.max(0, daysFrom(oldestDueDay, today));
}

/** Whether credit is held for the customer, and why. The blacklist wins over the overdue rule. */
export function creditHoldVerdict(facts: CreditHoldFacts): CreditHoldVerdict {
  const late = daysOverdue(facts.oldestDueDay, facts.today);
  if (facts.blacklistReason !== null) {
    return { held: true, kind: "blacklist", daysOverdue: late, message: `This customer is blacklisted for credit: ${facts.blacklistReason}` };
  }
  const limit = Math.max(1, Math.trunc(facts.holdDays));
  if (facts.enabled && late > limit) {
    return { held: true, kind: "overdue", daysOverdue: late, message: `Credit is on hold: the oldest due is ${late} days overdue (the limit is ${limit})` };
  }
  return { held: false, kind: null, daysOverdue: late, message: null };
}

export interface CreditHoldOverrideInput {
  reason?: string | null;
}

/**
 * What stands in the way of lifting a hold for one document: null when it may go through. A hold needs the override
 * permission and a reason of 3 to 500 characters; a document that is not held needs neither.
 */
export function creditOverrideProblem(verdict: Pick<CreditHoldVerdict, "held">, mayOverride: boolean, override: CreditHoldOverrideInput | null | undefined): "held" | "no_permission" | "no_reason" | null {
  if (!verdict.held) return null;
  if (!override) return "held";
  if (!mayOverride) return "no_permission";
  const reason = String(override.reason ?? "").trim();
  if (reason.length < 3 || reason.length > 500) return "no_reason";
  return null;
}

/** The oldest of the due days given (YYYY-MM-DD strings compare as days); null when none. */
export function oldestDay(days: ReadonlyArray<string | null | undefined>): string | null {
  let oldest: string | null = null;
  for (const day of days) if (day && (!oldest || day < oldest)) oldest = day;
  return oldest;
}
