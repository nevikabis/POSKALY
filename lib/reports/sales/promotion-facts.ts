import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales } from "@/lib/pg/schema";
import type { ReportViewer } from "@/lib/reports/report-context";
import { savingKey, type ComboSavingGroup } from "@/lib/reports/sales/combo-facts";
import { keptSales, windowInstants, windowNarrowing, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";

/**
 * The automatic offers sold, as the reports read them (docs/CRM_PLAN.md P41,
 * P42). An offer sits on its sale line as the line's own discount, `source`
 * "promotion" with the offer's id and receipt name, so every sales report
 * already counts its lines. What only the offer knows is read here: per
 * offer, the sales it was on, the units, what it took off and what its lines
 * came to.
 *
 * A fact is one offer line on a sale rung up in the period (the sale kept, as
 * sale-facts keeps it), one on a sale rung up before the period and voided in
 * it (taken back whole, on the void's day), or a return line of one, taken
 * back in the period: it gives back its units' share of the saving (the
 * line's net share is what `returnLineMoney` refunded) and its net.
 * - `saving`: what the offer took off (`line_discount.amount`, before tax);
 * - `net`: the line after every discount, before tax, as sale-facts reads it.
 */

const s = alias(sales, "s");
const r = alias(saleReturns, "r");

const PROMOTED = (line: "l" | "sl") => sql.raw(`(${line}.line_discount->>'source' = 'promotion')`);
const SAVING = (line: "l" | "sl") => sql.raw(`coalesce((${line}.line_discount->>'amount')::numeric, 0)`);
const NET = sql.raw(`(case when l.taxable is not null then l.taxable else l.amount - l.sale_discount end)`);
const RETURNED_SAVING = sql`(case when sl.qty > 0 then ${SAVING("sl")} * rl.qty / sl.qty else 0 end)`;

/** The facts of a window, one row per offer line on a sale, a void or a return. */
function promotionFactsQuery(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">): SQL {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  return sql`
    select s.sold_at as at, s.id as sale_id, s.location_id, s.cashier_id, s.customer_id, l.product_id, l.variant_id,
      l.line_discount->>'promotionId' as promotion_id, l.line_discount->>'label' as label,
      l.qty, ${SAVING("l")} as saving, ${NET} as net
    from sales s
    join sale_lines l on l.sale_id = s.id
    where ${PROMOTED("l")} and ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)}

    -- A sale rung up before the period and voided in it: its offers taken back on the void's day.
    union all
    select s.voided_at, null, s.location_id, s.cashier_id, s.customer_id, l.product_id, l.variant_id,
      l.line_discount->>'promotionId', l.line_discount->>'label',
      -l.qty, -${SAVING("l")}, -${NET}
    from sales s
    join sale_lines l on l.sale_id = s.id
    where ${PROMOTED("l")} and ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}

    -- A return line of an offer's line, at the branch and counter it came back at.
    union all
    select r.returned_at, null, r.location_id, r.cashier_id, r.customer_id, rl.product_id, rl.variant_id,
      sl.line_discount->>'promotionId', sl.line_discount->>'label',
      -rl.qty, -${RETURNED_SAVING}, -rl.amount
    from sale_returns r
    join sale_return_lines rl on rl.return_id = r.id
    join sale_lines sl on sl.id = rl.sale_line_id
    where ${PROMOTED("sl")} and ${onReturn} and ${inPeriod("r.returned_at")}`;
}

export interface PromotionSavings {
  /** The saving under each discounts row's key (`savingRowKey`), unrounded: a row takes it off before it rounds. */
  byKey: Map<string, number>;
  /** Sales rung up with an offer on them. */
  sales: number;
  /** Every saving in the window, rounded once. */
  saving: number;
}

/** The offers' savings in a window, grouped as the discounts report groups its rows. */
export async function promotionSavingsBy(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  group: ComboSavingGroup,
  currency: string,
): Promise<PromotionSavings> {
  const { rows } = await getDb().execute<{ group_key: string | null; saving: string; sales: string | number }>(sql`
    with facts as materialized (${promotionFactsQuery(window, viewer)})
    select f.group_key, sum(f.saving) as saving, count(distinct f.sale_id) as sales
    from (select ${savingKey(group, window.timezone)} as group_key, f.* from facts f) f
    group by grouping sets ((f.group_key), ())
    order by grouping(f.group_key)`);
  const byKey = new Map<string, number>();
  let all = { saving: 0, sales: 0 };
  // The grouping set `()` is the window's total; it sorts last.
  rows.forEach((row, index) => {
    if (index === rows.length - 1) all = { saving: Number(row.saving) || 0, sales: Number(row.sales) || 0 };
    else byKey.set(String(row.group_key ?? ""), Number(row.saving) || 0);
  });
  return { byKey, sales: all.sales, saving: quantizeToCurrency(all.saving, currency) };
}

/** One offer's figures over a window (a row of the Promotions report), or all of them. */
export interface PromotionSalesRow {
  /** The offer; null on the totals line. */
  promotionId: string | null;
  /** What the receipt called it, as last sold. */
  label: string;
  sales: number;
  qty: number;
  saving: number;
  net: number;
}

/** The offers sold in a window, one row per offer, and the totals line (its own fold: a sale with two offers counts once). */
export async function promotionSalesBy(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  currency: string,
): Promise<{ rows: PromotionSalesRow[]; all: PromotionSalesRow }> {
  const { rows } = await getDb().execute<{ promotion_id: string | null; label: string | null; sales: string | number; qty: string; saving: string; net: string }>(sql`
    with facts as materialized (${promotionFactsQuery(window, viewer)})
    select f.promotion_id,
      (array_agg(f.label order by f.at desc))[1] as label,
      count(distinct f.sale_id) as sales,
      sum(f.qty) as qty, sum(f.saving) as saving, sum(f.net) as net
    from facts f
    group by grouping sets ((f.promotion_id), ())
    order by grouping(f.promotion_id), sum(f.saving) desc`);
  const read = (row: (typeof rows)[number], total: boolean): PromotionSalesRow => ({
    promotionId: total ? null : (row.promotion_id ?? ""),
    label: total ? "" : (row.label ?? ""),
    sales: Number(row.sales) || 0,
    qty: Math.round((Number(row.qty) || 0) * 1000) / 1000,
    saving: quantizeToCurrency(Number(row.saving) || 0, currency),
    net: quantizeToCurrency(Number(row.net) || 0, currency),
  });
  const last = rows.length - 1;
  return {
    rows: rows.slice(0, Math.max(0, last)).map((row) => read(row, false)),
    all: last >= 0 ? read(rows[last]!, true) : { promotionId: null, label: "", sales: 0, qty: 0, saving: 0, net: 0 },
  };
}
