import "server-only";

import * as z from "zod";
import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { parseNumericOrNull } from "@/lib/pg/numeric";
import { branchWhere, isoOf, itemCells, itemLabels, num } from "@/lib/reports/inventory/inventory-report-sql";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Stock that does not sell: items with units on hand at a branch and no
 * sale there for the last N days (30 to 365). The last sale is the ledger's
 * last `sale` movement for that item at that branch (never sold = blank);
 * stock that arrived inside the window is not "dead" yet, so an item first
 * received less than N days ago is left out. Value at the branch's average
 * for a viewer who may see cost.
 */

type DeadRow = { product_id: string; variant_id: string | null; location_id: string; on_hand: string; avg_cost: string | null; last_sold_at: string | null };

/** The item's movements at the level's branch: the level's own ledger lines. */
const AT_LEVEL = sql`m.product_id = l.product_id and m.variant_id is not distinct from l.variant_id and m.location_id = l.location_id`;

export const deadStock = defineReport({
  key: "dead-stock",
  params: z.object({ days: z.enum(["30", "60", "90", "180", "365"]).default("90") }),
  run: async (input, viewer, clock) => {
    const days = Number(input.params.days);
    const since = new Date(clock.now.getTime() - days * 86_400_000);
    // The ledger is read twice per level: its last sale, then (for the levels still in) its first movement.
    const dead = sql`
      with sold as (
        select l.product_id, l.variant_id, l.location_id, l.on_hand, l.avg_cost,
          (select max(m.at) from stock_movements m where ${AT_LEVEL} and m.kind = 'sale') as last_sold_at
        from stock_levels l
        where ${branchWhere(viewer.scope, input.locationId, sql`l.location_id`)} and l.on_hand > 0
      )
      select l.* from sold l
      where (l.last_sold_at is null or l.last_sold_at < ${since})
        and (select min(m.at) from stock_movements m where ${AT_LEVEL}) < ${since}`;
    const db = getDb();
    const [{ rows: raw }, { rows: sums }] = await Promise.all([
      db.execute<DeadRow>(sql`
        select d.product_id, d.variant_id, d.location_id, d.on_hand, d.avg_cost, ${isoOf(sql`d.last_sold_at`)} as last_sold_at
        from (${dead}) d
        order by d.last_sold_at asc nulls first, d.on_hand desc, d.product_id collate "C", d.variant_id collate "C" nulls first, d.location_id collate "C"
        limit ${input.limit}`),
      db.execute<{ rows: string; units: string | null; value: string | null }>(sql`
        select count(*) as "rows", sum(d.on_hand) as units,
          sum(case when d.avg_cost is not null then d.on_hand * d.avg_cost else 0 end) as value
        from (${dead}) d`),
    ]);
    const count = num(sums[0]?.rows) > 0 ? sums[0]! : undefined;
    const [labels, branches] = await Promise.all([itemLabels(raw.map((row) => row.product_id)), locationNames(raw.map((row) => row.location_id))]);
    const cost = viewer.canViewCost;
    const rows: ReportRow[] = raw.map((row) => {
      const onHand = num(row.on_hand);
      const avgCost = parseNumericOrNull(row.avg_cost);
      return {
        cells: {
          ...itemCells(labels, row.product_id, row.variant_id),
          branch: branches.get(row.location_id) ?? "",
          onHand: roundQuantity(onHand),
          lastSoldAt: row.last_sold_at,
          ...(cost ? { value: avgCost !== null ? quantizeToCurrency(onHand * avgCost, clock.currency) : null } : {}),
        },
        href: `/products/${row.product_id}`,
      };
    });
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "onHand", kind: "number" },
      { key: "lastSoldAt", kind: "datetime" },
      ...(cost ? ([{ key: "value", kind: "money" }] as ReportColumn[]) : []),
    ];
    return {
      ...resultFrame("dead-stock", input, viewer, clock),
      columns,
      rows,
      totals: count ? { onHand: roundQuantity(num(count.units)), ...(cost ? { value: quantizeToCurrency(num(count.value), clock.currency) } : {}) } : null,
      notes: [{ key: "reports.notes.deadStock", values: { days } }],
      totalRows: num(count?.rows),
    };
  },
});
