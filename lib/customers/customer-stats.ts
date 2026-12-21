import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { customerBranchStats, customers, locations, saleReturns, sales } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * A customer's purchase figures per branch (docs/CRM_PLAN.md P10), kept in
 * `customer_branch_stats` for the customer list, the tier filter and the
 * segments: how many sales, what they came to, what came back, the first
 * and the last sale.
 *
 * The truth is the sales and their returns, counted as the Purchases tab
 * counts them (lib/customers/customer-purchases.ts) and as the crm
 * migration's backfill did: voided sales left out, a return counted at the
 * branch that took it. A row is rebuilt from that truth, never added to:
 * the sale hooks (lib/customers/customer-stats-hooks.ts) rebuild the
 * customer's row at the event's branch inside the event's transaction, a
 * merge rebuilds every branch of the kept customer, and the nightly
 * reconcile (lib/accounting/balance-caches.ts) finds and rebuilds a row that
 * drifted anyway. A customer with neither a sale nor a return at a branch
 * has no row there.
 *
 * Two events for one customer at one branch both write that row, so at
 * REPEATABLE READ the later one fails with a serialization failure and runs
 * again on a snapshot that holds the first (lib/pg/transaction.ts): neither
 * rebuild misses the other's sale.
 */

export interface CustomerBranchFigures {
  salesCount: number;
  salesTotal: number;
  returnsTotal: number;
  firstSaleAt: Date | null;
  lastSaleAt: Date | null;
}

function idOf(value: string, what: string): string {
  if (!isValidId(value)) throw new ValidationError(`Invalid ${what}`);
  return value.toLowerCase();
}

/**
 * The figures of every (customer, branch) pair the conditions keep, from the
 * documents: the crm migration's backfill as one select.
 */
function truthOf(salesWhere: SQL, returnsWhere: SQL): SQL {
  return sql`
    select customer_id, location_id, sum(sales_count)::int as sales_count, sum(sales_total) as sales_total,
      sum(returns_total) as returns_total, min(first_sale_at) as first_sale_at, max(last_sale_at) as last_sale_at
    from (
      select customer_id, location_id, count(*) as sales_count, sum(total) as sales_total, 0 as returns_total,
        min(sold_at) as first_sale_at, max(sold_at) as last_sale_at
      from ${sales}
      where customer_id is not null and status <> 'voided' and ${salesWhere}
      group by customer_id, location_id
      union all
      select customer_id, location_id, 0, 0, sum(total), null, null
      from ${saleReturns}
      where customer_id is not null and ${returnsWhere}
      group by customer_id, location_id
    ) as per_branch
    group by customer_id, location_id`;
}

const FIGURES = sql.raw("sales_count, sales_total, returns_total, first_sale_at, last_sale_at");

/**
 * Rebuild one customer's row at one branch from their sales and returns
 * there, in `tx`: written when it differs, deleted when nothing is left
 * (their one sale there voided). Returns whether the row changed.
 */
export async function recomputeCustomerBranchStats(tx: Tx, customerId: string, locationId: string): Promise<boolean> {
  const customer = idOf(customerId, "customer");
  const location = idOf(locationId, "branch");
  const pair = sql`customer_id = ${customer} and location_id = ${location}`;
  const result = await tx.execute<{ changed: number }>(sql`
    with truth as (${truthOf(pair, pair)}),
    upserted as (
      insert into ${customerBranchStats} (customer_id, location_id, ${FIGURES})
      select customer_id, location_id, ${FIGURES} from truth
      on conflict (customer_id, location_id) do update set
        sales_count = excluded.sales_count,
        sales_total = excluded.sales_total,
        returns_total = excluded.returns_total,
        first_sale_at = excluded.first_sale_at,
        last_sale_at = excluded.last_sale_at
      where (customer_branch_stats.sales_count, customer_branch_stats.sales_total, customer_branch_stats.returns_total,
          customer_branch_stats.first_sale_at, customer_branch_stats.last_sale_at)
        is distinct from (excluded.sales_count, excluded.sales_total, excluded.returns_total, excluded.first_sale_at, excluded.last_sale_at)
      returning 1
    ),
    deleted as (
      delete from ${customerBranchStats}
      where ${pair} and not exists (select 1 from truth)
      returning 1
    )
    select ((select count(*) from upserted) + (select count(*) from deleted))::int as changed`);
  return Number(result.rows[0]?.changed ?? 0) > 0;
}

/**
 * Rebuild every branch's row of one customer, in `tx`: the branches they
 * bought or returned at, and any row left where they no longer have either
 * (a customer merge, after their documents moved).
 */
export async function recomputeCustomerStats(tx: Tx, customerId: string): Promise<void> {
  const customer = idOf(customerId, "customer");
  const branches = await tx.execute<{ location_id: string }>(sql`
    select location_id from ${sales} where customer_id = ${customer}
    union select location_id from ${saleReturns} where customer_id = ${customer}
    union select location_id from ${customerBranchStats} where customer_id = ${customer}`);
  for (const { location_id } of branches.rows) await recomputeCustomerBranchStats(tx, customer, String(location_id));
}

export interface CustomerStatsDrift {
  customerId: string;
  locationId: string;
  /** The customer's name and the branch's, for the report. */
  name: string;
  branch: string;
  /** The row as kept; null: no row. */
  cached: CustomerBranchFigures | null;
  /** What the documents say; null: nothing there (the row should go). */
  truth: CustomerBranchFigures | null;
}

interface DriftRow extends Record<string, unknown> {
  checked: number;
  customer_id: string | null;
  location_id: string | null;
  customer_name: string | null;
  branch_name: string | null;
  t_present: boolean | null;
  t_count: number | null;
  t_total: string | null;
  t_returns: string | null;
  t_first: number | null;
  t_last: number | null;
  c_present: boolean | null;
  c_count: number | null;
  c_total: string | null;
  c_returns: string | null;
  c_first: number | null;
  c_last: number | null;
}

const atOf = (ms: number | null) => (ms === null ? null : new Date(Number(ms)));

function figuresOf(row: DriftRow, side: "t" | "c"): CustomerBranchFigures | null {
  if (!row[`${side}_present`]) return null;
  return {
    salesCount: Number(row[`${side}_count`] ?? 0),
    salesTotal: parseNumeric((row[`${side}_total`] as string | null) ?? 0),
    returnsTotal: parseNumeric((row[`${side}_returns`] as string | null) ?? 0),
    firstSaleAt: atOf(row[`${side}_first`] as number | null),
    lastSaleAt: atOf(row[`${side}_last`] as number | null),
  };
}

/** A timestamp as epoch milliseconds: the driver's text form of a raw select is not one `Date` reads everywhere. */
const ms = (column: string) => sql.raw(`(extract(epoch from ${column}) * 1000)::float8`);

/**
 * Every (customer, branch) row that differs from the documents, and the
 * pairs checked (rows and pairs with documents together): the reconcile's
 * report. At most `limit` drifted pairs, in id order.
 */
export async function findCustomerStatsDrift(options: { limit?: number } = {}): Promise<{ checked: number; drift: CustomerStatsDrift[] }> {
  const limit = Math.min(10_000, Math.max(1, options.limit ?? 1000));
  const result = await getDb().execute<DriftRow>(sql`
    with truth as (${truthOf(sql`true`, sql`true`)}),
    joined as (
      select coalesce(t.customer_id, c.customer_id) as customer_id, coalesce(t.location_id, c.location_id) as location_id,
        t.customer_id is not null as t_present, t.sales_count as t_count, t.sales_total as t_total, t.returns_total as t_returns,
        ${ms("t.first_sale_at")} as t_first, ${ms("t.last_sale_at")} as t_last,
        c.customer_id is not null as c_present, c.sales_count as c_count, c.sales_total as c_total, c.returns_total as c_returns,
        ${ms("c.first_sale_at")} as c_first, ${ms("c.last_sale_at")} as c_last,
        (t.customer_id is null or c.customer_id is null
          or (t.sales_count, t.sales_total, t.returns_total, t.first_sale_at, t.last_sale_at)
            is distinct from (c.sales_count, c.sales_total, c.returns_total, c.first_sale_at, c.last_sale_at)) as drifted
      from truth t
      full join ${customerBranchStats} c on c.customer_id = t.customer_id and c.location_id = t.location_id
    )
    select k.checked, d.*
    from (select count(*)::int as checked from joined) k
    left join lateral (
      select j.*, cu.name as customer_name, l.name as branch_name
      from joined j
      left join ${customers} cu on cu.id = j.customer_id
      left join ${locations} l on l.id = j.location_id
      where j.drifted
      order by j.customer_id, j.location_id
      limit ${limit}
    ) d on true`);
  const rows = result.rows;
  return {
    checked: Number(rows[0]?.checked ?? 0),
    drift: rows
      .filter((row) => row.customer_id && row.location_id)
      .map((row) => ({
        customerId: String(row.customer_id),
        locationId: String(row.location_id),
        name: row.customer_name ?? "",
        branch: row.branch_name ?? "",
        cached: figuresOf(row, "c"),
        truth: figuresOf(row, "t"),
      })),
  };
}
