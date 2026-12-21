import "server-only";

import { and, eq, isNotNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales } from "@/lib/pg/schema";
import { branchCondition, periodInstants, type ReportViewer } from "@/lib/reports/report-context";
import type { ReportPeriod } from "@/lib/reports/report-period";

/**
 * The one sales query every sales and profit report, and the dashboard,
 * folds (memory `vendor-order-metrics-architecture`: one metrics module). It
 * reads documents only — sales and their returns — never a balance cache.
 *
 * A fact is one sale line (rung up in the period, the sale not voided), one
 * return line (taken back in the period), or one line's share of money paid
 * on a sale later (in the period): a deposit's balance taken at the till, a
 * customer receipt applied to a credit sale, or that receipt reversed — or
 * one line of a sale voided in the period after being rung up before it,
 * taken back whole (`keptSales`; a sale voided in its own period is left
 * out). So a return or a void lowers the period it happened in, and money
 * counts on the day it came in, as the books do; a period's figures never
 * move when an older due is paid or an older sale voided later. Per fact:
 * - `net`: the line's value after its discounts, before tax (a return line's
 *   is the same share of it: T1's `returnLineMoney`); 0 for a payment;
 * - `tax`;
 * - `collected`: the money that came in for it, by the line's share of its
 *   sale (`total`, rounding included): a sale line, what the till took when
 *   it was rung up (`sale_tenders.kind = 'sale'`); a payment, what was paid;
 *   a return line, minus what went back out (refund and balances, not the due
 *   it took off);
 * - `due` = net + tax − collected: what the facts left owing — a sale on
 *   credit adds its due, a payment or a return takes some off — so a day can
 *   show a negative due when older dues were paid that day;
 * - `discount`: what the line's discounts took off its list price (its own
 *   and its share of the sale's: `unit_price × qty − net`); a return line
 *   gives its share back (negative), a void all of it; 0 for a payment;
 * - `stillDue`: a sale line's share of what its sale still owes today (the
 *   dashboard's "still due" under today's sales); 0 for the other facts;
 * - `cost`: quantity × the unit cost the line left at (`unit_cost`); null when
 *   the cost was never known — unknown, never 0 — so margins can say how
 *   much of the sales they could not cost.
 *
 * Gift card lines are left out: selling a card is money held for the
 * customer (L1's gift card report), not a sale of goods — the P&L agrees.
 *
 * The figures are summed exactly (`numeric`) and rounded to the currency
 * once, per row, as before.
 */

export interface SaleFactWindow {
  period: Pick<ReportPeriod, "from" | "to">;
  timezone: string;
  locationId: string | null;
  /**
   * The till's own view (Sales History): only what happened at a register —
   * sales rung up at one, returns taken at one, money paid on those sales —
   * so it adds up to the hub's register rows without the back office's.
   */
  tillOnly?: boolean;
  /**
   * Sales History G10: one register's or one cashier's facts — a sale rung up
   * at it or by them (and the money later paid on it), a return taken there
   * or by them.
   */
  registerId?: string | null;
  cashierId?: string | null;
  /**
   * An instant the window stops at before its last day ends: the dashboard
   * compares today so far with the same weekday last week up to the same
   * time, not with that whole day.
   */
  until?: Date;
}

/** How facts are grouped: a field of the fact, or a day/month/hour in the business timezone. */
export type FactGroup =
  | "day"
  | "month"
  | "hour"
  /** 0–143: the ten minutes since midnight, for the dashboard's sales overview of one day. */
  | "ten-minute"
  /** "1:9" … "7:20": the ISO weekday (Monday 1) and the hour, for the dashboard's busy hours. */
  | "weekday-hour"
  /** "<branch id>:2026-10-20": a branch's day, for the dashboard's branch trend lines. */
  | "branch-day"
  /** "<branch id>:2026-10-20:9": a branch's day and hour, for HR's labour against sales (docs/HRM_PLAN.md §4.16). */
  | "branch-day-hour"
  | "product"
  | "category"
  | "brand"
  | "customer"
  | "register"
  | "branch"
  | "staff"
  | "salesperson"
  | "all";

export interface FactTotals {
  /** Sales rung up (returns are not sales). */
  sales: number;
  /** Distinct customers named on those sales. */
  customers: number;
  qty: number;
  /** Net of returns. */
  net: number;
  /** Returned value (positive), already taken off `net`. */
  returns: number;
  tax: number;
  /** Money that came in during the period, less what went back out on returns. Gym & Club fixes (B9): store credit is not money in. */
  collected: number;
  /** Store credit spent on the period's sales, less store credit given back on its plan changes (neither is money). */
  credited: number;
  /** What the period left owing: net + tax − collected (below zero when more was paid off than added). */
  due: number;
  /** What the period's sales still owe today. */
  stillDue: number;
  /** Discounts given on the period's sales, less those given back on its returns. */
  discount: number;
  cost: number;
  /** The part of `net` whose cost is known. */
  costedNet: number;
  /** Whether any line had a known cost (a margin can be told). */
  costed: boolean;
}

/** A group with no facts (a quiet day): every figure 0, no margin to tell. */
export const NO_FACTS: FactTotals = {
  sales: 0,
  customers: 0,
  qty: 0,
  net: 0,
  returns: 0,
  tax: 0,
  collected: 0,
  credited: 0,
  due: 0,
  stillDue: 0,
  discount: 0,
  cost: 0,
  costedNet: 0,
  costed: false,
};

export interface FactRow extends FactTotals {
  key: string | number | null;
  /** For a product group: the variant, a name and a SKU as last sold. */
  variantId?: string | null;
  name?: string;
  sku?: string;
}

/**
 * The sale and the return as the queries below name them (`sales s`,
 * `sale_returns r`), for the conditions built from their columns.
 */
const s = alias(sales, "s");
const r = alias(saleReturns, "r");

/**
 * The branches a window reads (the viewer's scope, or the one asked for), the
 * till's view (a register named) and the register and cashier it narrows to,
 * as a condition on the table whose columns are given (a sale `s`, a return
 * `r`, a receipt). A table without a cashier is never narrowed by one.
 */
export function windowNarrowing(
  window: Pick<SaleFactWindow, "locationId" | "tillOnly" | "registerId" | "cashierId">,
  viewer: Pick<ReportViewer, "scope">,
  table: { locationId: AnyColumn; registerId: AnyColumn; cashierId?: AnyColumn },
): SQL {
  return (
    and(
      branchCondition(viewer.scope, window.locationId, table.locationId),
      window.tillOnly ? isNotNull(table.registerId) : undefined,
      window.registerId ? eq(table.registerId, window.registerId.toLowerCase()) : undefined,
      window.cashierId && table.cashierId ? eq(table.cashierId, window.cashierId.toLowerCase()) : undefined,
    ) ?? sql`true`
  );
}

/** The window's `[start, end)`: its days in the business timezone, cut at `until` when that comes first. */
export function windowInstants(window: Pick<SaleFactWindow, "period" | "timezone" | "until">): { start: Date; end: Date } {
  const instants = periodInstants(window.period, window.timezone);
  return { start: instants.start, end: window.until && window.until < instants.end ? window.until : instants.end };
}

/**
 * A void, as the books post it (R4): a sale voided in the same period it was
 * rung up in never happened and is left out whole; one voided after the
 * period stays in it as it was; one voided in the period but rung up before
 * it is taken off here, on the day of the void (the void facts below). So a
 * closed period never changes. These are the sales whose facts in a period
 * count: not voided, voided after its end, or (for money paid in it) rung up
 * before it — their void, if in the period, takes the money back. A
 * condition on the sale `s`.
 */
export function keptSales(start: Date, end: Date, { soldBefore = false } = {}): SQL {
  return sql`(s.status <> 'voided' or s.voided_at >= ${end}${soldBefore ? sql` or s.sold_at < ${start}` : sql``})`;
}

/** A sale line `l`'s value after its discounts, before tax: the taxable base when it was taxed, else its amount less its share of the sale's discount. */
export const LINE_NET = sql.raw("(case when l.taxable is not null then l.taxable else l.amount - l.sale_discount end)");
const LINE_TAX = sql.raw("coalesce(l.tax, 0)");
/** List price less the net: the line's own discount and its share of the sale's (an inclusive sale's price is net of tax). */
const LINE_DISCOUNT = sql`(l.unit_price * l.qty - ${LINE_NET})`;

/** `amount` × the line's share of its sale `s` (`total`; nothing when the sale came to nothing). */
const lineShare = (amount: SQL) => sql`(case when s.total > 0 then ${amount} * (${LINE_NET} + ${LINE_TAX}) / s.total else 0 end)`;

/** The fields a fact takes from its sale `s` and the sale's line `l`. */
const LINE_FIELDS = sql.raw("s.location_id, s.register_id, s.cashier_id, s.salesperson_id, s.customer_id, l.product_id, l.variant_id, l.kind, l.name, l.sku");

/** A payment's share of one line: money in (or back out, a negative `amount`), no goods, no value. */
const paymentFact = (at: SQL, amount: SQL) =>
  sql`select ${at}, null, true, ${LINE_FIELDS}, 0, 0, 0, ${lineShare(amount)}, 0, 0, 0, null`;

/**
 * Gym & Club fixes (B9): a gym plan change's credit (`gym_money_events` `change_credit`: Dr sales returns / Cr store credit, as
 * its journal posts it) is a return of the old plan's unused days, at the branch it was made at: no money went out, the customer
 * holds it as store credit. Never at a till, so a till's view leaves it out.
 */
function planChangeCreditFacts(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">, inPeriod: (column: string) => SQL): SQL {
  const atTill = Boolean(window.tillOnly || window.registerId || window.cashierId);
  const branch = window.locationId ? sql`e.location_id = ${window.locationId.toLowerCase()}` : sql`true`;
  const scope = viewer.scope.locationIds === null ? sql`true` : viewer.scope.locationIds.length ? sql`e.location_id in (${sql.join(viewer.scope.locationIds.map((id) => sql`${id}`), sql`, `)})` : sql`false`;
  return sql`
      union all
      select e.created_at, null, true, e.location_id, null, null, null, e.customer_id,
        mp.product_id, null, 'service', coalesce(m.plan_name, 'Plan change'), null,
        0, -e.amount, 0, 0, -e.amount, 0, 0, null
      from gym_money_events e
      join gym_plan_changes c on c.id = e.plan_change_id
      left join memberships m on m.id = c.from_membership_id
      left join membership_plans mp on mp.id = m.plan_id
      where e.kind = 'change_credit' and ${atTill ? sql`false` : sql`true`} and ${branch} and ${scope} and ${inPeriod("e.created_at")}`;
}

/** The facts of a window, one row each, gift cards left out. */
function factsQuery(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">): SQL {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  return sql`
    select * from (
      select s.sold_at as at, s.id as sale_id, false as not_sale, ${LINE_FIELDS},
        l.qty as qty, ${LINE_NET} as net, ${LINE_TAX} as tax,
        -- What the till took when the sale was rung up; a balance paid later is its own fact below.
        ${lineShare(sql`least(paid.at_sale, s.total)`)} as collected,
        -- Gym & Club fixes (B9): store credit spent on the sale is not money in; it is its own figure, so the due stays right.
        ${lineShare(sql`least(paid.credit, greatest(s.total - paid.at_sale, 0))`)} as credited,
        ${lineShare(sql`s.due`)} as still_due,
        ${LINE_DISCOUNT} as discount,
        l.unit_cost * l.qty as cost
      from sales s
      join sale_lines l on l.sale_id = s.id
      cross join lateral (
        select coalesce(sum(t.amount) filter (where t.method <> 'store_credit'), 0) as at_sale,
          coalesce(sum(t.amount) filter (where t.method = 'store_credit'), 0) as credit
        from sale_tenders t where t.sale_id = s.id and t.kind <> 'balance'
      ) paid
      where ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)}

      -- A deposit's balance taken in the period, on a sale rung up at any time.
      union all
      ${paymentFact(sql`t.collected_at`, sql`t.amount`)}
      from sales s
      join sale_tenders t on t.sale_id = s.id
      join sale_lines l on l.sale_id = s.id
      where ${onSale} and ${keptSales(start, end, { soldBefore: true })} and t.kind = 'balance' and ${inPeriod("t.collected_at")}

      -- A sale rung up before the period and voided in it: every line, and every payment it took, taken back on the void's day.
      union all
      select s.voided_at, null, true, ${LINE_FIELDS},
        -l.qty, -${LINE_NET}, -${LINE_TAX},
        -${lineShare(sql`least(paid.any_way, s.total)`)},
        -${lineShare(sql`least(paid.credit, greatest(s.total - paid.any_way, 0))`)},
        0, -${LINE_DISCOUNT}, -(l.unit_cost * l.qty)
      from sales s
      join sale_lines l on l.sale_id = s.id
      cross join lateral (
        select coalesce(sum(t.amount) filter (where t.method <> 'store_credit'), 0) as any_way,
          coalesce(sum(t.amount) filter (where t.method = 'store_credit'), 0) as credit
        from sale_tenders t where t.sale_id = s.id
      ) paid
      where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}

      -- G2's customer receipts: an allocation pays a credit sale on its day; a reversal takes it back on its own.
      union all
      ${paymentFact(sql`m.at`, sql`m.amount`)}
      from (
        select a.sale_id, a.at, a.amount
        from customer_receipt_allocations a
        where a.sale_id is not null and ${inPeriod("a.at")}
        union all
        select a.sale_id, c.reversed_at, -a.amount
        from customer_receipt_allocations a
        join customer_receipts c on c.id = a.receipt_id
        where a.sale_id is not null and c.status = 'reversed' and ${inPeriod("c.reversed_at")}
      ) m
      join sales s on s.id = m.sale_id
      join sale_lines l on l.sale_id = s.id
      where ${onSale} and ${keptSales(start, end, { soldBefore: true })}

      -- A return line, at the branch and counter it was taken at.
      union all
      select r.returned_at, null, true, r.location_id, r.register_id, r.cashier_id, r.salesperson_id, r.customer_id,
        rl.product_id, rl.variant_id, rl.kind, rl.name, rl.sku,
        -rl.qty, -rl.amount, -rl.tax,
        -- What went back out: the refund and the balances (L1); the rest of the total took the due off.
        case when r.total > 0 then -(least(back.amount, r.total) * (rl.amount + rl.tax)) / r.total else 0 end,
        0,
        0,
        -- The discount the returned units had, given back (the amount is net of it).
        rl.amount - rl.unit_price * rl.qty,
        -(rl.unit_cost * rl.qty)
      from sale_returns r
      join sale_return_lines rl on rl.return_id = r.id
      cross join lateral (select r.refund_amount + coalesce(sum(b.amount), 0) as amount from sale_return_balance_refunds b where b.return_id = r.id) back
      where ${onReturn} and ${inPeriod("r.returned_at")}
      ${planChangeCreditFacts(window, viewer, inPeriod)}
    ) facts
    where kind <> 'gift_card'`;
}

/** The key a fact is folded under (text; an hour's and a ten minutes' read back as numbers). */
function groupKey(group: FactGroup, timezone: string): SQL {
  const local = sql`(f.at at time zone ${timezone})`;
  const day = sql`to_char(${local}, 'YYYY-MM-DD')`;
  switch (group) {
    case "day":
      return day;
    case "month":
      return sql`to_char(${local}, 'YYYY-MM')`;
    case "hour":
      return sql`extract(hour from ${local})::int::text`;
    case "ten-minute":
      return sql`(extract(hour from ${local})::int * 6 + floor(extract(minute from ${local}) / 10)::int)::text`;
    case "weekday-hour":
      return sql`extract(isodow from ${local})::int || ':' || extract(hour from ${local})::int`;
    case "branch-day":
      return sql`f.location_id || ':' || ${day}`;
    case "branch-day-hour":
      return sql`f.location_id || ':' || ${day} || ':' || extract(hour from ${local})::int`;
    case "product":
      return sql`f.product_id`;
    case "category":
      return sql`p.category_id`;
    case "brand":
      return sql`p.brand_id`;
    case "customer":
      return sql`f.customer_id`;
    case "register":
      return sql`f.register_id`;
    case "branch":
      return sql`f.location_id`;
    case "salesperson":
      return sql`f.salesperson_id`;
    case "staff":
      return sql`f.cashier_id`;
    case "all":
      return sql`null::text`;
  }
}

const NUMERIC_KEYS = new Set<FactGroup>(["hour", "ten-minute"]);

/**
 * The facts folded by `group`, as one `select` tagged `fold`. A sale counts
 * once in a group however many of its lines are there, and its customer
 * once. A category or brand is reached through the product today (a product
 * without one is "none"); a sale of two teas counts once under Drinks, and
 * the rows carry no customer count, no name and no SKU.
 */
function foldQuery(group: FactGroup, fold: number, timezone: string): SQL {
  const byClass = group === "category" || group === "brand";
  return sql`(
    select ${fold}::int as fold, f.group_key, f.group_variant,
      count(distinct f.sale_id) filter (where not f.not_sale) as sales,
      ${byClass ? sql`0` : sql`count(distinct f.customer_id) filter (where not f.not_sale)`} as customers,
      sum(f.qty) as qty,
      sum(f.net) as net,
      -coalesce(sum(f.net) filter (where f.not_sale), 0) as returns,
      sum(f.tax) as tax,
      sum(f.collected) as collected,
      sum(f.credited) as credited,
      sum(f.still_due) as still_due,
      sum(f.discount) as discount,
      coalesce(sum(f.cost), 0) as cost,
      coalesce(sum(f.net) filter (where f.cost is not null), 0) as costed_net,
      count(*) filter (where f.cost is not null) as costed_lines,
      -- The name and SKU the item had on its latest fact (a sale, a return or a payment on it).
      ${byClass ? sql`null` : sql`(array_agg(f.name order by f.at desc))[1]`} as name,
      ${byClass ? sql`null` : sql`(array_agg(f.sku order by f.at desc))[1]`} as sku
    from (
      select ${groupKey(group, timezone)} as group_key, ${group === "product" ? sql`f.variant_id` : sql`null::varchar`} as group_variant, f.*
      from facts f
      ${byClass ? sql`left join products p on p.id = f.product_id` : sql``}
    ) f
    group by f.group_key, f.group_variant
  )`;
}

type RawFold = {
  fold: number;
  group_key: string | null;
  group_variant: string | null;
  sales: string | number;
  customers: string | number;
  qty: string;
  net: string;
  returns: string;
  tax: string;
  collected: string;
  credited: string;
  still_due: string;
  discount: string;
  cost: string;
  costed_net: string;
  costed_lines: string | number;
  name: string | null;
  sku: string | null;
};

const round3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;

function roundTotals(row: Omit<FactRow, "due">, currency: string): FactRow {
  const money = (value: number) => quantizeToCurrency(Number(value) || 0, currency);
  const net = money(row.net);
  const tax = money(row.tax);
  const collected = money(row.collected);
  const credited = money(row.credited);
  return {
    ...row,
    qty: round3(Number(row.qty) || 0),
    net,
    returns: money(row.returns),
    tax,
    collected,
    credited,
    // From the rounded figures, so a row's net + tax is its collected + store credit + due to the cent.
    due: money(net + tax - collected - credited),
    stillDue: money(row.stillDue),
    discount: money(row.discount),
    cost: money(row.cost),
    costedNet: money(row.costedNet),
  };
}

/**
 * Sales facts folded several ways (a report's rows and its totals line, the
 * dashboard's days and products): one statement, the facts worked out once
 * (a materialized CTE) and folded by each group.
 */
export async function foldSaleFactsBy<G extends FactGroup>(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  groups: readonly G[],
  currency: string,
): Promise<Record<G, FactRow[]>> {
  const folds = groups.map(() => [] as RawFold[]);
  if (groups.length > 0) {
    const { rows } = await getDb().execute<RawFold>(sql`
      with facts as materialized (${factsQuery(window, viewer)})
      ${sql.join(
        groups.map((group, index) => foldQuery(group, index, window.timezone)),
        sql` union all `,
      )}`);
    for (const row of rows) folds[Number(row.fold)]!.push(row);
  }
  return Object.fromEntries(groups.map((group, index) => [group, rowsOf(folds[index]!, group, currency)])) as Record<G, FactRow[]>;
}

function rowsOf(raw: RawFold[], group: FactGroup, currency: string): FactRow[] {
  const byClass = group === "category" || group === "brand";
  return raw.map((row) => {
    const key = row.group_key === null ? null : NUMERIC_KEYS.has(group) ? Number(row.group_key) : row.group_key;
    return roundTotals(
      {
        key,
        ...(group === "product" ? { variantId: row.group_variant ?? null } : {}),
        name: byClass ? undefined : (row.name ?? undefined),
        sku: byClass ? undefined : (row.sku ?? undefined),
        sales: Number(row.sales),
        customers: Number(row.customers),
        qty: Number(row.qty),
        net: Number(row.net),
        returns: Number(row.returns),
        tax: Number(row.tax),
        collected: Number(row.collected),
        credited: Number(row.credited),
        stillDue: Number(row.still_due),
        discount: Number(row.discount),
        cost: Number(row.cost),
        costedNet: Number(row.costed_net),
        costed: Number(row.costed_lines) > 0,
      },
      currency,
    );
  });
}

/**
 * The average sale (Sales History G3): what the sales rung up came to, after
 * discounts and before tax — every other figure beside it is before tax —
 * over how many there were. Returns are left out: they are not sales, and a
 * day of returns must not drag the average of the day's sales down, or below
 * zero. 0 with no sale.
 */
export function averageSale(row: Pick<FactTotals, "sales" | "net" | "returns">, currency: string): number {
  return row.sales ? quantizeToCurrency((row.net + row.returns) / row.sales, currency) : 0;
}

/** What came in, less what went back out on returns. */
export function collectedOf(row: Pick<FactTotals, "collected">, currency: string): number {
  return quantizeToCurrency(row.collected, currency);
}

/**
 * The margin on the costed part, its share of it, and how much of the net was
 * costed. Null when no line had a known cost. The share is over the size of
 * the costed net, so a period of returns only (net −100, cost −60: 40 of
 * margin given back) reads −40%, never +40%; a sale and its full return keep
 * a known margin of 0, and a costed giveaway (net 0, cost 5) a margin of −5.
 */
export function marginOf(row: Pick<FactTotals, "net" | "cost" | "costedNet" | "costed">, currency: string): {
  margin: number | null;
  marginPercent: number | null;
  coverage: number | null;
} {
  const costed = row.costed;
  const margin = costed ? quantizeToCurrency(row.costedNet - row.cost, currency) : null;
  return {
    margin,
    marginPercent: costed && row.costedNet !== 0 ? Math.round(((row.costedNet - row.cost) / Math.abs(row.costedNet)) * 10000) / 100 : null,
    coverage: row.net !== 0 ? Math.round((row.costedNet / row.net) * 10000) / 100 : null,
  };
}
