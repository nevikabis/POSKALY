import * as z from "zod";
import { sql } from "drizzle-orm";

import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { parseNumericOrNull } from "@/lib/pg/numeric";
import { branchWhere, itemCells, itemLabels, num } from "./inventory-report-sql";
import { defineReport, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";

/**
 * Stock aging (CG-02, D-457): how long the units on hand have been on the
 * shelf, item by branch, in four bands (0–30, 31–60, 61–90 and over 90 days).
 *
 * The ledger keeps one average cost, not layers, so a unit's age is read the
 * way a FIFO shelf ages: the units on hand are the latest to arrive. Each
 * level's arrivals (opening, receipts, transfers in, returns and positive
 * adjustments or counts) are read newest first and fill the level's on-hand
 * quantity until it is covered; units no recorded arrival covers (stock older
 * than the ledger's first row) count as over 90 days. Only a level's latest
 * `ARRIVALS_READ` arrivals are read, which covers any shelf a business keeps
 * and bounds the work per level.
 *
 * Value at the level's average cost, for a viewer who may see cost: the
 * level's whole value and the part over 90 days.
 */

export const STOCK_AGING_BANDS = ["0-30", "31-60", "61-90", "90+"] as const;
const ARRIVALS_READ = 500;
// CG-44 (D-497): an item traded in and a warranty claim's faulty unit arrive too (their units in, qty > 0).
const ARRIVAL_KINDS = sql`('opening', 'sale_return', 'purchase_receipt', 'transfer_in', 'adjustment', 'count', 'trade_in', 'warranty')`;

type AgingRow = {
  product_id: string;
  variant_id: string | null;
  location_id: string;
  on_hand: string;
  avg_cost: string | null;
  d30: string | null;
  d60: string | null;
  d90: string | null;
  oldest_days: string | null;
};

/**
 * BT T3 Fashion (posmic D-767): the aged levels as a query of their own (one row per item and branch with stock: on
 * hand, the four bands, the oldest unit's days), so the Collection performance report reads the same ages.
 */
export function agedStockSql(scope: Parameters<typeof branchWhere>[0], locationId: string | null | undefined, now: Date) {
  const day = (days: number) => new Date(now.getTime() - days * 86_400_000);
  // Per level: its latest arrivals, newest first, each taking the part of the on-hand quantity still uncovered.
  return sql`
      with levels as (
        select l.product_id, l.variant_id, l.location_id, l.on_hand, l.avg_cost
        from stock_levels l
        where ${branchWhere(scope, locationId, sql`l.location_id`)} and l.on_hand > 0
      ),
      arrivals as (
        select lv.product_id, lv.variant_id, lv.location_id, lv.on_hand, lv.avg_cost, a.at, a.qty,
          sum(a.qty) over (partition by lv.product_id, lv.variant_id, lv.location_id order by a.at desc, a.id desc) as through
        from levels lv
        cross join lateral (
          select m.at, m.qty, m.id from stock_movements m
          where m.product_id = lv.product_id and m.variant_id is not distinct from lv.variant_id and m.location_id = lv.location_id
            and m.qty > 0 and m.kind in ${ARRIVAL_KINDS}
          order by m.at desc, m.id desc
          limit ${ARRIVALS_READ}
        ) a
      ),
      taken as (
        select product_id, variant_id, location_id, at, least(qty, on_hand - (through - qty)) as units
        from arrivals
        where through - qty < on_hand
      ),
      banded as (
        select lv.product_id, lv.variant_id, lv.location_id, lv.on_hand, lv.avg_cost,
          coalesce(sum(t.units) filter (where t.at >= ${day(30)}), 0) as d30,
          coalesce(sum(t.units) filter (where t.at < ${day(30)} and t.at >= ${day(60)}), 0) as d60,
          coalesce(sum(t.units) filter (where t.at < ${day(60)} and t.at >= ${day(90)}), 0) as d90,
          coalesce(sum(t.units), 0) as covered,
          min(t.at) as oldest_at
        from levels lv
        left join taken t on t.product_id = lv.product_id and t.variant_id is not distinct from lv.variant_id and t.location_id = lv.location_id
        group by lv.product_id, lv.variant_id, lv.location_id, lv.on_hand, lv.avg_cost
      )
      select b.*, b.on_hand - b.d30 - b.d60 - b.d90 as over90,
        case when b.covered < b.on_hand then null else floor(extract(epoch from (${now}::timestamptz - b.oldest_at)) / 86400) end as oldest_days
      from banded b`;
}

export const stockAging = defineReport({
  key: "stock-aging",
  params: z.object({ aged: z.enum(["all", "over30", "over60", "over90"]).default("all") }),
  run: async (input, viewer, clock) => {
    const now = clock.now;
    const aged = agedStockSql(viewer.scope, input.locationId, now);
    const band = input.params.aged;
    const keep =
      band === "over90" ? sql`a.over90 > 0` : band === "over60" ? sql`a.over90 + a.d90 > 0` : band === "over30" ? sql`a.on_hand - a.d30 > 0` : sql`true`;
    const db = getDb();
    const [{ rows: raw }, { rows: sums }] = await Promise.all([
      db.execute<AgingRow & { over90: string }>(sql`
        select a.product_id, a.variant_id, a.location_id, a.on_hand, a.avg_cost, a.d30, a.d60, a.d90, a.over90, a.oldest_days
        from (${aged}) a
        where ${keep}
        order by a.over90 desc, a.on_hand desc, a.product_id collate "C", a.variant_id collate "C" nulls first, a.location_id collate "C"
        limit ${input.limit}`),
      db.execute<{ rows: string; units: string | null; d30: string | null; d60: string | null; d90: string | null; over90: string | null; value: string | null; value90: string | null }>(sql`
        select count(*) as "rows", sum(a.on_hand) as units, sum(a.d30) as d30, sum(a.d60) as d60, sum(a.d90) as d90, sum(a.over90) as over90,
          sum(case when a.avg_cost is not null then a.on_hand * a.avg_cost else 0 end) as value,
          sum(case when a.avg_cost is not null then a.over90 * a.avg_cost else 0 end) as value90
        from (${aged}) a
        where ${keep}`),
    ]);
    const sum = sums[0];
    const [labels, branches] = await Promise.all([itemLabels(raw.map((row) => row.product_id)), locationNames(raw.map((row) => row.location_id))]);
    const cost = viewer.canViewCost;
    const money = (units: number, avgCost: number | null) => (avgCost !== null ? quantizeToCurrency(units * avgCost, clock.currency) : null);
    const rows: ReportRow[] = raw.map((row) => {
      const avgCost = parseNumericOrNull(row.avg_cost);
      const onHand = num(row.on_hand);
      const over90 = num(row.over90);
      return {
        cells: {
          ...itemCells(labels, row.product_id, row.variant_id),
          branch: branches.get(row.location_id) ?? "",
          onHand: roundQuantity(onHand),
          days0to30: roundQuantity(num(row.d30)),
          days31to60: roundQuantity(num(row.d60)),
          days61to90: roundQuantity(num(row.d90)),
          daysOver90: roundQuantity(over90),
          oldestDays: row.oldest_days === null ? null : num(row.oldest_days),
          ...(cost ? { value: money(onHand, avgCost), valueOver90: money(over90, avgCost) } : {}),
        },
        href: `/products/${row.product_id}`,
      };
    });
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "onHand", kind: "number" },
      { key: "days0to30", kind: "number" },
      { key: "days31to60", kind: "number" },
      { key: "days61to90", kind: "number" },
      { key: "daysOver90", kind: "number" },
      { key: "oldestDays", kind: "number" },
      ...(cost ? ([{ key: "value", kind: "money" }, { key: "valueOver90", kind: "money" }] as ReportColumn[]) : []),
    ];
    const present = num(sum?.rows) > 0;
    return {
      ...resultFrame("stock-aging", input, viewer, clock),
      columns,
      rows,
      totals: present
        ? {
            onHand: roundQuantity(num(sum!.units)),
            days0to30: roundQuantity(num(sum!.d30)),
            days31to60: roundQuantity(num(sum!.d60)),
            days61to90: roundQuantity(num(sum!.d90)),
            daysOver90: roundQuantity(num(sum!.over90)),
            ...(cost ? { value: quantizeToCurrency(num(sum!.value), clock.currency), valueOver90: quantizeToCurrency(num(sum!.value90), clock.currency) } : {}),
          }
        : null,
      notes: [{ key: "reports.notes.stockAging" }],
      totalRows: num(sum?.rows),
    };
  },
});
