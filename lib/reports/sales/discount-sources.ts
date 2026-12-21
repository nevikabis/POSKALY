import "server-only";

import { sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales } from "@/lib/pg/schema";
import type { ReportViewer } from "@/lib/reports/report-context";
import { keptSales, windowInstants, windowNarrowing, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";

/**
 * The discounts report's "By kind" (docs/CRM_PLAN.md §4.10): what came off as
 * a line's own discount, as a sale discount typed at the till, and as a
 * coupon. The same facts as every other grouping of the report
 * (lib/reports/sales/sale-facts.ts): sale lines rung up in the period, a void
 * in it of a sale rung up before, and the returns taken in it, gift cards
 * left out, so the three rows add up to the report's total.
 *
 * A line's discount (`unit_price × qty − net`) splits in two: its own
 * (`unit_price × qty − amount`) and its share of the sale's (`amount − net`),
 * a coupon's when the sale's discount came from one (`discount_meta.source`).
 * A return gives its discount back in the same proportions as the line it
 * came from. A combo's own saving sits in its parts' line discount: the
 * report takes it off the "line" row (sales-discounts.ts), and a sale whose
 * only line discount is that saving is not counted as given one.
 */

export const DISCOUNT_SOURCES = ["line", "sale", "coupon"] as const;
export type DiscountSource = (typeof DISCOUNT_SOURCES)[number];

export interface DiscountSourceRow {
  source: DiscountSource;
  /** Sales rung up in the period that were given a discount of this kind (a line's, or the sale's own). */
  sales: number;
  /** What came off, less what returns gave back. */
  discount: number;
}

const s = alias(sales, "s");
const r = alias(saleReturns, "r");

const NET = (line: string) => sql.raw(`(case when ${line}.taxable is not null then ${line}.taxable else ${line}.amount - ${line}.sale_discount end)`);
const OWN = (line: string) => sql.raw(`(${line}.unit_price * ${line}.qty - ${line}.amount)`);
const SHARE = (line: string) => sql`(${sql.raw(line)}.amount - ${NET(line)})`;
/**
 * A line discount someone gave: not a combo's saving alone (only its `extra`, a discount on top, is given),
 * nor an automatic offer's (CRM 2 P42: it has a row of its own, sales-discounts.ts).
 */
const GIVEN_LINE = (line: string) =>
  sql.raw(
    `(${line}.line_discount is not null and ${line}.line_discount->>'source' is distinct from 'promotion' and (${line}.line_discount->>'source' is distinct from 'combo' or coalesce((${line}.line_discount->>'extra')::numeric, 0) > 0))`,
  );
const SALE_KIND = (sale: string) => sql.raw(`(case when ${sale}.discount_meta->>'source' = 'coupon' then 'coupon' else 'sale' end)`);

type Raw = { source: DiscountSource; sales: string | number; discount: string | null };

/** The period's discounts by kind, each kind a row (a zero included). */
export async function discountsBySource(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">, currency: string): Promise<DiscountSourceRow[]> {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  // The part of a line's discount that was its own: what a return gives back is split by it.
  const ownPart = sql`(case when (l.unit_price * l.qty - ${NET("l")}) <> 0 then ${OWN("l")} / (l.unit_price * l.qty - ${NET("l")}) else 1 end)`;
  const { rows } = await getDb().execute<Raw>(sql`
    with facts as (
      -- A sale counts under a kind only when it was given one: a price's rounding, or a combo's own saving, is no discount.
      select case when ${GIVEN_LINE("l")} then s.id end as sale_id, 'line' as source, ${OWN("l")} as discount
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)} and l.kind <> 'gift_card'
      union all
      select case when s.discount_meta is not null then s.id end, ${SALE_KIND("s")}, ${SHARE("l")}
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)} and l.kind <> 'gift_card'

      -- A sale rung up before the period and voided in it: its discounts taken back on the void's day.
      union all
      select null, 'line', -${OWN("l")}
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start} and l.kind <> 'gift_card'
      union all
      select null, ${SALE_KIND("s")}, -${SHARE("l")}
      from sales s join sale_lines l on l.sale_id = s.id
      where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start} and l.kind <> 'gift_card'

      -- A return line gives back its discount (as the sales facts read it), split as its sale line's was.
      union all
      select null, 'line', (rl.amount - rl.unit_price * rl.qty) * ${ownPart}
      from sale_returns r
      join sale_return_lines rl on rl.return_id = r.id
      join sale_lines l on l.id = rl.sale_line_id
      where ${onReturn} and ${inPeriod("r.returned_at")} and rl.kind <> 'gift_card'
      union all
      select null, ${SALE_KIND("os")}, (rl.amount - rl.unit_price * rl.qty) * (1 - ${ownPart})
      from sale_returns r
      join sale_return_lines rl on rl.return_id = r.id
      join sale_lines l on l.id = rl.sale_line_id
      join sales os on os.id = l.sale_id
      where ${onReturn} and ${inPeriod("r.returned_at")} and rl.kind <> 'gift_card'
    )
    select source,
      count(distinct sale_id) filter (where sale_id is not null and discount <> 0) as sales,
      sum(discount) as discount
    from facts
    group by source`);
  const bySource = new Map(rows.map((row) => [row.source, row]));
  return DISCOUNT_SOURCES.map((source) => {
    const row = bySource.get(source);
    return { source, sales: Number(row?.sales ?? 0), discount: quantizeToCurrency(Number(row?.discount ?? 0), currency) };
  });
}
