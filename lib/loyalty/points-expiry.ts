import "server-only";

import { and, asc, eq, gt, isNull, lte, or, type SQL } from "drizzle-orm";
import { expireLoyaltyPoints, readLoyaltySettings, type LoyaltySettingsSource } from "@/lib/loyalty/loyalty";
import { addMonths, pointsExpireAt, pointsExpiryRule, type PointsExpiryRule } from "@/lib/loyalty/points-expiry-rules";
import { getDb } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";

/**
 * Loyalty points expiry, in the daily digest (CRM 2, D6, P30–P33;
 * lib/notifications/scheduled-events.ts runs both):
 *
 * - **Expiry.** Each active customer whose points have gone
 *   `pointsExpireAfterMonths` months with no earn and no redeem loses them
 *   all: one `expire` row and its journal (`expireLoyaltyPoints`). Their
 *   lifetime points, and so their tier, stay.
 * - **Notice** (`pointsExpiringSoon`): the customers whose points expire
 *   within Settings → Loyalty "Tell the customer" days, for the
 *   `pointsExpiring` notice.
 * - **Neither** while expiry is off, or loyalty is (./points-expiry-rules.ts).
 *
 * The clock is the later of the customer's last earn or redeem and the day
 * expiry was switched on (P31). The query finds the candidates by their
 * clock with a few days to spare (a month's last day is clamped), and
 * `pointsExpireAt` decides. Works in batches by id; safe to run twice, or two
 * at once (`expireLoyaltyPoints` locks the customer and keys the row).
 */

export const POINTS_EXPIRY_BATCH = 200;
/** Batches per run: a backlog bigger than this goes on the next run. */
export const POINTS_EXPIRY_MAX_BATCHES = 50;

/** Days either side of a clock found by months: 31 January + 1 month is 28 February. */
const MONTH_SLACK_DAYS = 4;
const DAY_MS = 86_400_000;

interface RunOptions {
  now?: Date;
  settings?: LoyaltySettingsSource;
  batchSize?: number;
  maxBatches?: number;
}

export interface PointsExpiryCandidate {
  customerId: string;
  points: number;
  expiresAt: Date;
}

/** The customer's clock (P31) as SQL: `greatest(coalesce(last, since), since)`, for a bound on it. */
function clockBounds(rule: PointsExpiryRule, bounds: { atMost: Date; after?: Date }): SQL | null {
  if (rule.since > bounds.atMost) return null;
  const last = customers.loyaltyLastActivityAt;
  return and(
    or(isNull(last), lte(last, bounds.atMost)),
    bounds.after && rule.since <= bounds.after ? gt(last, bounds.after) : undefined,
  )!;
}

/** Active customers holding points whose clock is in the bounds, in batches by id; the ones `keep` takes. */
async function candidates(
  rule: PointsExpiryRule,
  bounds: { atMost: Date; after?: Date },
  keep: (expiresAt: Date) => boolean,
  options: RunOptions,
  each: (batch: PointsExpiryCandidate[]) => Promise<void>,
): Promise<void> {
  const where = clockBounds(rule, bounds);
  if (!where) return;
  const batchSize = options.batchSize ?? POINTS_EXPIRY_BATCH;
  let after: string | null = null;
  for (let batch = 0; batch < (options.maxBatches ?? POINTS_EXPIRY_MAX_BATCHES); batch += 1) {
    const rows = await getDb()
      .select({ _id: customers._id, points: customers.balanceLoyaltyPoints, lastActivityAt: customers.loyaltyLastActivityAt })
      .from(customers)
      .where(and(gt(customers.balanceLoyaltyPoints, 0), eq(customers.isActive, true), where, after ? gt(customers._id, after) : undefined))
      .orderBy(asc(customers._id))
      .limit(batchSize);
    if (rows.length === 0) break;
    after = rows[rows.length - 1]!._id;
    const found: PointsExpiryCandidate[] = [];
    for (const row of rows) {
      const points = Number(row.points ?? 0);
      const expiresAt = pointsExpireAt({ balance: points, lastActivityAt: row.lastActivityAt }, rule);
      if (expiresAt && keep(expiresAt)) found.push({ customerId: row._id, points, expiresAt });
    }
    if (found.length > 0) await each(found);
    if (rows.length < batchSize) break;
  }
}

/** Expires every balance whose time has come; how many customers and points. */
export async function expireDuePoints(options: RunOptions = {}): Promise<{ customers: number; points: number }> {
  const now = options.now ?? new Date();
  const { loyalty } = await readLoyaltySettings(options.settings);
  const rule = pointsExpiryRule(loyalty);
  const result = { customers: 0, points: 0 };
  if (!rule) return result;
  const atMost = new Date(addMonths(now, -rule.months).getTime() + MONTH_SLACK_DAYS * DAY_MS);
  await candidates(rule, { atMost }, (expiresAt) => expiresAt <= now, options, async (batch) => {
    for (const candidate of batch) {
      // One customer that cannot move now never holds up the rest.
      const row = await expireLoyaltyPoints({ customerId: candidate.customerId, rule, now, settings: options.settings }).catch((error) => {
        console.error(`points expiry failed for customer ${candidate.customerId}:`, error);
        return null;
      });
      if (!row) continue;
      result.customers += 1;
      result.points += -row.points;
    }
  });
  return result;
}

/** The customers whose points expire after `now` and no later than `until` (P33's notice). */
export async function pointsExpiringSoon(options: RunOptions & { until: Date }): Promise<PointsExpiryCandidate[]> {
  const now = options.now ?? new Date();
  const { loyalty } = await readLoyaltySettings(options.settings);
  const rule = pointsExpiryRule(loyalty);
  if (!rule) return [];
  const atMost = new Date(addMonths(options.until, -rule.months).getTime() + MONTH_SLACK_DAYS * DAY_MS);
  const after = new Date(addMonths(now, -rule.months).getTime() - MONTH_SLACK_DAYS * DAY_MS);
  const out: PointsExpiryCandidate[] = [];
  await candidates(rule, { atMost, after }, (expiresAt) => expiresAt > now && expiresAt <= options.until, options, async (batch) => {
    out.push(...batch);
  });
  return out;
}
