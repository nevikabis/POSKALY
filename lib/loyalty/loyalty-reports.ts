import "server-only";

import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { readLoyaltySettings } from "@/lib/loyalty/loyalty";
import { valueOfPoints } from "@/lib/loyalty/loyalty-rules";
import { getDb } from "@/lib/pg/client";

/**
 * The loyalty report R1 places in the reports hub (PLAN §4.3-ক): points
 * issued, taken back, redeemed, adjusted and expired in a period, and what is still
 * owed to customers — the liability G1 books as `loyalty_liability`.
 *
 * `outstanding.points` is every row up to `to`; its value is shown two ways:
 * at today's value per point (what the points would pay now) and as booked
 * (Σ of each row's own value — what the ledger carries when the value per
 * point changed along the way).
 */
export interface LoyaltyReport {
  currency: string;
  from: string | null;
  to: string;
  issued: { points: number; value: number; sales: number };
  reversed: { points: number; value: number };
  redeemed: { points: number; value: number; sales: number };
  adjusted: { points: number; value: number };
  /** CRM 2 P30: points that ran out unused, as positive figures. */
  expired: { points: number; value: number };
  outstanding: { points: number; value: number; bookedValue: number; customers: number };
}

type Bucket = { kind: string; reverses: string | null; points: number; value: number; sales: number };

export async function loyaltyReport(params: { from?: Date | null; to?: Date | null } = {}): Promise<LoyaltyReport> {
  const to = params.to ?? new Date();
  const from = params.from ?? null;
  const { loyalty, currency } = await readLoyaltySettings();
  const db = getDb();
  const { rows: buckets } = await db.execute<{ kind: string; reverses: string | null; points: string; value: string; sales: string }>(sql`
    select kind, reverses, sum(points) as points, sum(value) as value, count(distinct sale_id) as sales
    from loyalty_transactions
    where ${from ? sql`at >= ${from} and ` : sql``}at <= ${to}
    group by kind, reverses`);
  const period: Bucket[] = buckets.map((row) => ({
    kind: row.kind,
    reverses: row.reverses ?? null,
    points: Number(row.points),
    value: Number(row.value),
    sales: Number(row.sales),
  }));
  const pick = (kind: string, reverses: string | null = null) =>
    period.find((row) => row.kind === kind && (row.reverses ?? null) === reverses) ?? { points: 0, value: 0, sales: 0 };
  const money = (value: number) => quantizeToCurrency(value, currency);

  const earn = pick("earn");
  const reverseEarn = pick("reverse", "earn");
  const redeem = pick("redeem");
  const reverseRedeem = pick("reverse", "redeem");
  const adjust = pick("adjust");
  const expire = pick("expire");

  const [{ rows: owedRows }, { rows: holderRows }] = await Promise.all([
    db.execute<{ points: string | null; value: string | null }>(sql`
      select sum(points) as points, sum(value) as value from loyalty_transactions where at <= ${to}`),
    db.execute<{ customers: string }>(sql`
      select count(*) as customers from (
        select customer_id from loyalty_transactions where at <= ${to} group by customer_id having sum(points) > 0
      ) holders`),
  ]);
  const outstandingPoints = Number(owedRows[0]?.points ?? 0);

  return {
    currency,
    from: from ? from.toISOString() : null,
    to: to.toISOString(),
    issued: { points: earn.points, value: money(earn.value), sales: earn.sales },
    reversed: { points: -reverseEarn.points, value: money(-reverseEarn.value) },
    redeemed: { points: -(redeem.points + reverseRedeem.points), value: money(-(redeem.value + reverseRedeem.value)), sales: redeem.sales },
    adjusted: { points: adjust.points, value: money(adjust.value) },
    expired: { points: -expire.points, value: money(-expire.value) },
    outstanding: {
      points: outstandingPoints,
      value: outstandingPoints > 0 ? valueOfPoints(outstandingPoints, loyalty.valuePerPoint, currency) : 0,
      bookedValue: money(Number(owedRows[0]?.value ?? 0)),
      customers: Number(holderRows[0]?.customers ?? 0),
    },
  };
}
