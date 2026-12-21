import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { saleReturns, sales } from "@/lib/pg/schema";
import type { ReportNote } from "@/lib/reports/report-types";
import type { ReportViewer } from "@/lib/reports/report-context";
import { keptSales, windowInstants, windowNarrowing, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";

/**
 * The combos sold, as the reports read them (docs/COMBO_PLAN.md §6 Phase 4A).
 * A combo is sold as its parts — ordinary sale lines naming it — so every
 * sales and profit report already counts the parts under their own products
 * (sale-facts.ts needed no change). What only the combo knows is read here:
 * how many combos went, what the parts would have come to bought one by one,
 * and the saving the combo's price gave.
 *
 * A fact is one combo on a sale rung up in the period (the sale kept, as
 * sale-facts keeps it), one taken back in the period, or one on a sale rung
 * up before the period and voided in it (taken back whole, on the void's
 * day). Per fact, the parts summed:
 * - `list`: the parts' list price × units, before tax (a return line's own);
 * - `net`: what they sold for after every discount, before tax — sale-facts'
 *   line net, so the combo's figures add up to its parts' in the item reports;
 * - `saving`: the combo's own saving (the part's `line_discount` from the
 *   combo, less `extra`, a discount given on top of it); a return gives back
 *   its units' share of it;
 * - `cost`: units × the cost they left at; unknown (null) is never 0.
 * The rest of `list − net` is the discount given on top of the combo: its
 * `extra` and its share of the sale's discount.
 */

const s = alias(sales, "s");
const r = alias(saleReturns, "r");

/** A sale line's net, as sale-facts reads it. */
const netOf = (line: "l" | "sl") => sql.raw(`(case when ${line}.taxable is not null then ${line}.taxable else ${line}.amount - ${line}.sale_discount end)`);
const LINE_NET = netOf("l");
/** The combo's own saving on the sale line `line` (its `extra` is a discount on top, not the offer). */
const savingOf = (line: "l" | "sl") =>
  sql.raw(
    `(case when ${line}.line_discount->>'source' = 'combo' then coalesce((${line}.line_discount->>'amount')::numeric, 0) - coalesce((${line}.line_discount->>'extra')::numeric, 0) else 0 end)`,
  );
/**
 * The saving a return line `rl` of the part's line `sl` gives back: all the
 * discount it gives back (list less refund) but its share of the discount on
 * top. The refund of a combo is shared across its parts to the cent
 * (`comboReturnMoney`), so the cent a part's refund rounds by stays with the
 * offer and the discount given by hand comes back exactly pro rata.
 */
const RETURNED_SAVING = sql`(rl.unit_price * rl.qty - rl.amount
  - case when sl.qty > 0 then (sl.unit_price * sl.qty - ${netOf("sl")} - ${savingOf("sl")}) * rl.qty / sl.qty else 0 end)`;

/** One combo's parts on a sale, summed. */
const PARTS = sql`
  select sum(l.unit_price * l.qty) as list, sum(${LINE_NET}) as net, sum(${savingOf("l")}) as saving,
    sum(l.unit_cost * l.qty) as cost,
    coalesce(sum(${LINE_NET}) filter (where l.unit_cost is not null), 0) as costed_net,
    count(*) filter (where l.unit_cost is not null) as costed_lines
  from sale_lines l
  where l.combo_id = sc.id`;

/** The facts of a window, one row per combo per sale, return or void. */
function comboFactsQuery(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">): SQL {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  return sql`
    select s.sold_at as at, s.id as sale_id, s.location_id, s.cashier_id, s.customer_id,
      sc.product_id, sc.name, sc.sku, sc.qty as sold, 0 as returned,
      p.list, p.net, p.saving, p.cost, p.costed_net, p.costed_lines
    from sales s
    join sale_combos sc on sc.sale_id = s.id
    cross join lateral (${PARTS}) p
    where ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)}

    -- A sale rung up before the period and voided in it: its combos taken back on the void's day.
    union all
    select s.voided_at, null, s.location_id, s.cashier_id, s.customer_id,
      sc.product_id, sc.name, sc.sku, -sc.qty, 0,
      -p.list, -p.net, -p.saving, -p.cost, -p.costed_net, p.costed_lines
    from sales s
    join sale_combos sc on sc.sale_id = s.id
    cross join lateral (${PARTS}) p
    where ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}

    -- Whole combos taken back, at the branch and counter they came back at.
    union all
    select r.returned_at, null, r.location_id, r.cashier_id, r.customer_id,
      sc.product_id, sc.name, sc.sku, 0, b.combos,
      -b.list, -b.net, -b.saving, -b.cost, -b.costed_net, b.costed_lines
    from sale_returns r
    cross join lateral (
      select sl.combo_id,
        -- Whole combos (D2): every part comes back k × its units in one.
        max(round(rl.qty / sl.combo_qty_each)) as combos,
        sum(rl.unit_price * rl.qty) as list,
        sum(rl.amount) as net,
        sum(${RETURNED_SAVING}) as saving,
        sum(rl.unit_cost * rl.qty) as cost,
        coalesce(sum(rl.amount) filter (where rl.unit_cost is not null), 0) as costed_net,
        count(*) filter (where rl.unit_cost is not null) as costed_lines
      from sale_return_lines rl
      join sale_lines sl on sl.id = rl.sale_line_id
      where rl.return_id = r.id and sl.combo_id is not null
      group by sl.combo_id
    ) b
    join sale_combos sc on sc.id = b.combo_id
    where ${onReturn} and ${inPeriod("r.returned_at")}`;
}

/**
 * The combo's saving on each part's line, a fact per line as sale-facts has
 * them (a sale, a void before the period, a return): what the discounts
 * report takes off its rows to show on a row of its own.
 */
function savingFactsQuery(window: SaleFactWindow, viewer: Pick<ReportViewer, "scope">): SQL {
  const { start, end } = windowInstants(window);
  const onSale = windowNarrowing(window, viewer, s);
  const onReturn = windowNarrowing(window, viewer, r);
  const inPeriod = (column: string) => sql`${sql.raw(column)} >= ${start} and ${sql.raw(column)} < ${end}`;
  return sql`
    select s.sold_at as at, s.id as sale_id, s.location_id, s.cashier_id, s.customer_id, l.product_id, l.variant_id, ${savingOf("l")} as saving
    from sales s
    join sale_lines l on l.sale_id = s.id
    where l.combo_id is not null and ${onSale} and ${inPeriod("s.sold_at")} and ${keptSales(start, end)}
    union all
    select s.voided_at, null, s.location_id, s.cashier_id, s.customer_id, l.product_id, l.variant_id, -${savingOf("l")}
    from sales s
    join sale_lines l on l.sale_id = s.id
    where l.combo_id is not null and ${onSale} and s.status = 'voided' and ${inPeriod("s.voided_at")} and s.sold_at < ${start}
    union all
    select r.returned_at, null, r.location_id, r.cashier_id, r.customer_id, rl.product_id, rl.variant_id, -${RETURNED_SAVING}
    from sale_returns r
    join sale_return_lines rl on rl.return_id = r.id
    join sale_lines sl on sl.id = rl.sale_line_id
    where sl.combo_id is not null and ${onReturn} and ${inPeriod("r.returned_at")}`;
}

/** The ways the discounts report groups its rows (sales-discounts.ts). */
export type ComboSavingGroup = "staff" | "product" | "customer" | "location" | "day";

/** A fact's row key as the discounts report groups it (the offers' savings read it too, promotion-facts.ts). */
export function savingKey(group: ComboSavingGroup, timezone: string): SQL {
  switch (group) {
    case "staff":
      return sql`f.cashier_id`;
    case "product":
      return sql`f.product_id || ':' || coalesce(f.variant_id, '')`;
    case "customer":
      return sql`f.customer_id`;
    case "location":
      return sql`f.location_id`;
    case "day":
      return sql`to_char(f.at at time zone ${timezone}, 'YYYY-MM-DD')`;
  }
}

/** A discounts row's key as `comboSavingsBy` keys it: a product's with its variant. */
export function savingRowKey(group: ComboSavingGroup, row: { key: string | number | null; variantId?: string | null }): string {
  return group === "product" ? `${row.key ?? ""}:${row.variantId ?? ""}` : String(row.key ?? "");
}

export interface ComboSavings {
  /** The saving under each row's key (`savingRowKey`), unrounded: a row takes it off before it rounds. */
  byKey: Map<string, number>;
  /** Sales rung up with a combo on them. */
  sales: number;
  /** Every saving in the window, rounded once. */
  saving: number;
}

/** The combos' savings in a window, grouped as the discounts report groups its rows. */
export async function comboSavingsBy(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  group: ComboSavingGroup,
  currency: string,
): Promise<ComboSavings> {
  const { rows } = await getDb().execute<{ group_key: string | null; saving: string; sales: string | number }>(sql`
    with facts as materialized (${savingFactsQuery(window, viewer)})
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

/** One combo's figures over a window (a row of the Combo sales report), or all of them. */
export interface ComboSalesRow {
  /** The combo product; null on the totals line. */
  productId: string | null;
  name: string;
  sku: string;
  /** Sales it was rung up on. */
  sales: number;
  /** Combos rung up, less those on older sales voided in the period. */
  sold: number;
  /** Whole combos taken back in the period. */
  returned: number;
  list: number;
  saving: number;
  net: number;
  cost: number;
  costedNet: number;
  costed: boolean;
}

type RawComboRow = {
  product_id: string | null;
  name: string | null;
  sku: string | null;
  sales: string | number;
  sold: string;
  returned: string;
  list: string;
  saving: string;
  net: string;
  cost: string;
  costed_net: string;
  costed_lines: string | number;
};

/**
 * The combos sold in a window, one row per combo product (named as last
 * sold), and the totals line: its own fold, so a sale with two combos counts
 * once.
 */
export async function comboSalesBy(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  currency: string,
): Promise<{ rows: ComboSalesRow[]; all: ComboSalesRow }> {
  const { rows } = await getDb().execute<RawComboRow>(sql`
    with facts as materialized (${comboFactsQuery(window, viewer)})
    select f.product_id,
      (array_agg(f.name order by f.at desc))[1] as name,
      (array_agg(f.sku order by f.at desc))[1] as sku,
      count(distinct f.sale_id) as sales,
      sum(f.sold) as sold, sum(f.returned) as returned,
      sum(f.list) as list, sum(f.saving) as saving, sum(f.net) as net,
      coalesce(sum(f.cost), 0) as cost, sum(f.costed_net) as costed_net, sum(f.costed_lines) as costed_lines
    from facts f
    group by grouping sets ((f.product_id), ())
    order by grouping(f.product_id)`);
  const money = (value: string) => quantizeToCurrency(Number(value) || 0, currency);
  const read = (row: RawComboRow, total: boolean): ComboSalesRow => ({
    productId: total ? null : row.product_id,
    name: total ? "" : (row.name ?? ""),
    sku: total ? "" : (row.sku ?? ""),
    sales: Number(row.sales) || 0,
    sold: Number(row.sold) || 0,
    returned: Number(row.returned) || 0,
    list: money(row.list),
    saving: money(row.saving),
    net: money(row.net),
    cost: money(row.cost),
    costedNet: money(row.costed_net),
    costed: Number(row.costed_lines) > 0,
  });
  const last = rows.length - 1;
  return {
    rows: rows.slice(0, Math.max(0, last)).map((row) => read(row, false)),
    all: last >= 0 ? read(rows[last]!, true) : { ...NO_COMBOS },
  };
}

const NO_COMBOS: ComboSalesRow = { productId: null, name: "", sku: "", sales: 0, sold: 0, returned: 0, list: 0, saving: 0, net: 0, cost: 0, costedNet: 0, costed: false };

/**
 * The item reports count a combo's parts under their own products: the note
 * they carry once the business has a combo, so no one looks for the combo
 * there (the Combo sales report has it).
 */
export async function comboPartsNotes(): Promise<ReportNote[]> {
  const { rows } = await getDb().execute<{ found: number }>(sql`select 1 as found from products where kind = 'combo' limit 1`);
  return rows.length > 0 ? [{ key: "reports.notes.comboParts" }] : [];
}
