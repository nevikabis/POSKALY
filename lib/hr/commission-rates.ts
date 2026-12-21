import "server-only";

import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { businessDay, isDay, resolveTimeZone } from "@/lib/dates/business-time";
import { rateOn, type RateEntry } from "@/lib/hr/commission-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employees, payRunLines, payRuns, staffCommissionRates, users } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";

export { rateOn, rateTrail, rateTrailText, type RateEntry } from "@/lib/hr/commission-rules";

/**
 * A login's own commission percent, by day (docs/HRM_PLAN.md P28 a, §4.9):
 * `staff_commission_rates` holds each rate from the day it starts, so an old
 * sale keeps the rate of its own day when the rate changes later. It works
 * whatever the HR switch says (P37): the Team page writes it.
 *
 * `setCommissionRate` is the one writer. It also writes today's rate to
 * `users.commission_rate`, which older code and the staff CSV still read.
 * A login with no history row at all (a row written outside this path)
 * reads that column for every day, as before the history existed.
 *
 * A change from a past day moves the commission of the sales since then, so
 * the caller confirms it (`confirmBackdated`), and it is refused while an
 * approved pay run covers any of those days: what was paid stays paid (§9).
 */

/** Pay runs whose figures are fixed: approved, and paid or partly paid. */
const SETTLED_PAY_RUNS = ["approved", "part_paid", "paid"] as const;

export interface CommissionRateRow {
  effectiveFrom: string;
  rate: number | null;
  setByName: string | null;
  createdAt: string;
}

const toRate = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** The business's today, on its clock. */
export async function businessToday(now = new Date()): Promise<string> {
  const settings = await getSettingsLean();
  return businessDay(now, resolveTimeZone(settings.general?.timezone));
}

/** A login's history, the newest start first. */
export async function commissionHistory(userId: string, executor: Executor = getDb()): Promise<CommissionRateRow[]> {
  if (!isValidId(userId)) return [];
  const rows = await executor
    .select({
      effectiveFrom: staffCommissionRates.effectiveFrom,
      rate: staffCommissionRates.rate,
      setByName: staffCommissionRates.setByName,
      createdAt: staffCommissionRates.createdAt,
    })
    .from(staffCommissionRates)
    .where(eq(staffCommissionRates.userId, userId.toLowerCase()));
  return rows
    .map((row) => ({ effectiveFrom: row.effectiveFrom, rate: toRate(row.rate), setByName: row.setByName ?? null, createdAt: new Date(row.createdAt).toISOString() }))
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
}

/**
 * Each login's rate entries, for the calculation: its history, or, with none,
 * `users.commission_rate` from the first day there is. A login with neither
 * has no entries (no rate on any day).
 */
export async function commissionHistories(userIds: readonly string[], executor: Executor = getDb()): Promise<Map<string, RateEntry[]>> {
  const ids = [...new Set(userIds.filter(isValidId).map((id) => id.toLowerCase()))];
  const histories = new Map<string, RateEntry[]>();
  if (ids.length === 0) return histories;
  const [rows, current] = await Promise.all([
    executor
      .select({ userId: staffCommissionRates.userId, effectiveFrom: staffCommissionRates.effectiveFrom, rate: staffCommissionRates.rate })
      .from(staffCommissionRates)
      .where(inArray(staffCommissionRates.userId, ids)),
    executor.select({ id: users.id, rate: users.commissionRate }).from(users).where(inArray(users.id, ids)),
  ]);
  for (const row of rows) {
    const list = histories.get(row.userId) ?? [];
    list.push({ effectiveFrom: row.effectiveFrom, rate: toRate(row.rate) });
    histories.set(row.userId, list);
  }
  for (const user of current) {
    if (!histories.has(user.id) && user.rate !== null && user.rate !== undefined) {
      histories.set(user.id, [{ effectiveFrom: "0001-01-01", rate: toRate(user.rate) }]);
    }
  }
  return histories;
}

export interface CommissionRateChange {
  userId: string;
  /** A percent 0–100 (two decimals kept), or null for none from that day. */
  rate: number | null;
  /** The first day it applies; today when not given. */
  effectiveFrom?: string;
  /** A past day was confirmed by the person ("this changes the commission on sales since …"). */
  confirmBackdated?: boolean;
  by: { userId: string | null; name: string | null };
  /** The business's today; read from the settings when not given. */
  today?: string;
}

export interface CommissionRateResult {
  effectiveFrom: string;
  rate: number | null;
  /** The rate that applied on `effectiveFrom` before this change. */
  previousRate: number | null;
  /** Today's rate after it, as `users.commission_rate` now holds. */
  todayRate: number | null;
}

/**
 * The first approved pay run covering a day from `from` up to (not including)
 * `until` with this login's HR file in it; null when there is none.
 */
async function settledPayRunOver(tx: Executor, userId: string, from: string, until: string | null) {
  const [row] = await tx
    .select({ periodStart: payRuns.periodStart, periodEnd: payRuns.periodEnd })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .innerJoin(employees, eq(employees._id, payRunLines.employeeId))
    .where(
      and(
        eq(employees.userId, userId),
        eq(payRunLines.active, true),
        inArray(payRuns.status, [...SETTLED_PAY_RUNS]),
        // A bonus run (HRM2 E2) pays no commission and settles no period.
        eq(payRuns.kind, "regular"),
        sql`${payRuns.periodEnd} >= ${from}`,
        until === null ? undefined : sql`${payRuns.periodStart} < ${until}`,
      ),
    )
    .orderBy(asc(payRuns.periodStart))
    .limit(1);
  return row ?? null;
}

/**
 * Sets a login's rate from a day on, in the caller's transaction: the history
 * row (a second change on the same day replaces it) and today's rate on the
 * login. The login's row is locked first, so two changes at once apply one
 * after the other.
 */
export async function setCommissionRate(tx: Tx, change: CommissionRateChange): Promise<CommissionRateResult> {
  const userId = change.userId.toLowerCase();
  if (change.rate !== null && (!Number.isFinite(change.rate) || change.rate < 0 || change.rate > 100)) {
    throw new ValidationError({ commissionRate: ["Commission must be between 0% and 100%"] });
  }
  const rate = change.rate === null ? null : Math.round(change.rate * 100) / 100;
  const today = change.today ?? (await businessToday());
  const effectiveFrom = change.effectiveFrom ?? today;
  if (!isDay(effectiveFrom)) throw new ValidationError({ effectiveFrom: ["Pick the day the rate starts"] });
  if (effectiveFrom < today && !change.confirmBackdated) {
    const error = new ValidationError({ effectiveFrom: [`A rate from ${effectiveFrom} changes the commission on sales since then: confirm it first`] });
    error.message = error.errors.effectiveFrom![0]!;
    throw error;
  }

  const [login] = await tx
    .select({ id: users.id, rate: users.commissionRate, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, userId))
    .for("update")
    .limit(1);
  if (!login) throw new ValidationError({ userId: ["That login no longer exists"] });

  const history = (await commissionHistory(userId, tx)).map(({ effectiveFrom: from, rate: value }) => ({ effectiveFrom: from, rate: value }));
  // A rate written before the history existed: kept from the login's first day, so the days before this change keep it.
  if (history.length === 0 && login.rate !== null && login.rate !== undefined) {
    const first = businessDay(new Date(login.createdAt), resolveTimeZone((await getSettingsLean()).general?.timezone));
    const since = first < effectiveFrom ? first : null;
    if (since) {
      await tx.insert(staffCommissionRates).values({ userId, effectiveFrom: since, rate: toRate(login.rate), setByUserId: null, setByName: null }).onConflictDoNothing();
      history.push({ effectiveFrom: since, rate: toRate(login.rate) });
    }
  }

  const [next] = await tx
    .select({ effectiveFrom: staffCommissionRates.effectiveFrom })
    .from(staffCommissionRates)
    .where(and(eq(staffCommissionRates.userId, userId), gt(staffCommissionRates.effectiveFrom, effectiveFrom)))
    .orderBy(asc(staffCommissionRates.effectiveFrom))
    .limit(1);
  const covered = await settledPayRunOver(tx, userId, effectiveFrom, next?.effectiveFrom ?? null);
  if (covered) {
    throw new ConflictError(
      `An approved pay run (${covered.periodStart} to ${covered.periodEnd}) already paid commission at the old rate: pick a day after ${covered.periodEnd}`,
      { code: "COMMISSION_PAID", periodStart: covered.periodStart, periodEnd: covered.periodEnd },
    );
  }

  const previousRate = rateOn(history, effectiveFrom);
  const byName =
    change.by.name ??
    (change.by.userId ? ((await tx.select({ name: users.name }).from(users).where(eq(users.id, change.by.userId)).limit(1))[0]?.name ?? null) : null);
  await tx
    .insert(staffCommissionRates)
    .values({ userId, effectiveFrom, rate, setByUserId: change.by.userId, setByName: byName })
    .onConflictDoUpdate({
      target: [staffCommissionRates.userId, staffCommissionRates.effectiveFrom],
      set: { rate, setByUserId: change.by.userId, setByName: byName, createdAt: sql`now()` },
    });
  const after = [...history.filter((entry) => entry.effectiveFrom !== effectiveFrom), { effectiveFrom, rate }];
  const todayRate = rateOn(after, today);
  await tx.update(users).set({ commissionRate: todayRate }).where(eq(users.id, userId));
  return { effectiveFrom, rate, previousRate, todayRate };
}

/**
 * The activity log entry of a dated change (Staff review T2): the rate and the
 * day it starts, before and after. A percent, never a sum of money.
 */
export async function auditCommissionRateSet(
  context: AuditContext,
  member: { id: string; email: string },
  result: CommissionRateResult,
): Promise<void> {
  const words = (rate: number | null) => (rate === null ? "none" : `${rate}%`);
  await audit(context, {
    action: "UPDATE",
    resource: "user",
    resourceId: member.id,
    resourceName: member.email,
    changes: {
      before: { commissionRate: result.previousRate, commissionFrom: result.effectiveFrom },
      after: { commissionRate: result.rate, commissionFrom: result.effectiveFrom },
      fields: ["commissionRate"],
      summary: `Commission of ${member.email}: ${words(result.previousRate)} → ${words(result.rate)} from ${result.effectiveFrom}`,
    },
  });
}
