import { normalizeLoyaltySettings, type LoyaltySettings } from "@/lib/settings/sections/loyalty";

/**
 * When a customer's loyalty points expire (CRM 2, D6, P30–P31): all of them,
 * once `pointsExpireAfterMonths` months pass with no earn and no redeem. The
 * clock starts at the later of their last earn or redeem
 * (`customers.loyalty_last_activity_at`) and the day expiry was switched on
 * (`pointsExpirySince`), so switching it on takes nobody's points that night.
 *
 * Off while loyalty is off (nobody can earn or spend to keep their points),
 * while the months are empty, and while the start day is missing.
 *
 * Client-safe and pure: the nightly job (./points-expiry.ts), the customer's
 * Loyalty tab, the till's customer chip and the invoice read the same date.
 */

export interface PointsExpiryRule {
  months: number;
  since: Date;
}

/** The rule in force, or null while points never expire. */
export function pointsExpiryRule(
  loyalty: Pick<LoyaltySettings, "enabled" | "pointsExpireAfterMonths" | "pointsExpirySince">,
): PointsExpiryRule | null {
  if (!loyalty.enabled || loyalty.pointsExpireAfterMonths === null || !loyalty.pointsExpirySince) return null;
  const since = new Date(loyalty.pointsExpirySince);
  if (!Number.isFinite(since.getTime())) return null;
  return { months: loyalty.pointsExpireAfterMonths, since };
}

/**
 * `at` plus whole calendar months, in UTC; a day the month lacks falls to its
 * last day (31 January + 1 month = 28 or 29 February).
 */
export function addMonths(at: Date, months: number): Date {
  const out = new Date(at.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, lastDay));
  return out;
}

/** Where the customer's clock counts from (P31): the later of their last earn or redeem and the switch-on day. */
export function pointsExpiryClock(lastActivityAt: Date | string | null | undefined, rule: PointsExpiryRule): Date {
  const last = lastActivityAt ? new Date(lastActivityAt) : null;
  return last && Number.isFinite(last.getTime()) && last > rule.since ? last : rule.since;
}

/** When the customer's points expire, or null: nothing to expire, or expiry is off. */
export function pointsExpireAt(
  customer: { balance: number; lastActivityAt: Date | string | null | undefined },
  rule: PointsExpiryRule | null,
): Date | null {
  if (!rule || !(customer.balance > 0)) return null;
  return addMonths(pointsExpiryClock(customer.lastActivityAt, rule), rule.months);
}

/**
 * The date a customer view carries (the till's chip, P33), from the settings
 * as stored: an ISO instant, or null.
 */
export function pointsExpiryOf(
  customer: { balances: { loyaltyPoints: number }; loyaltyLastActivityAt?: Date | string | null },
  loyalty: unknown,
): string | null {
  const at = pointsExpireAt(
    { balance: customer.balances.loyaltyPoints, lastActivityAt: customer.loyaltyLastActivityAt },
    pointsExpiryRule(normalizeLoyaltySettings(loyalty)),
  );
  return at ? at.toISOString() : null;
}
