import "server-only";

import * as z from "zod";
import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { branchWhere, isoOf, itemCells, itemLabels, num } from "@/lib/reports/inventory/inventory-report-sql";
import { periodInstants } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * What was sold that the shelf did not have: the movements the ledger
 * marked `oversold` in the period (an outflow that left its level below
 * zero, at the till or, where Settings → Inventory allows it, in the back
 * office), per item and branch. How many times, the units that went below
 * zero (`unitsBelowZero` in lib/inventory/stock-math.ts: only the part past
 * zero, not the whole sale), when it last happened and where the level
 * stands now; for a viewer who may see cost, those units at the cost they
 * left at. `still=now` keeps the items still below zero today. Each row
 * opens its movements.
 */

/** `unitsBelowZero(qty, qtyAfter)` over a movement `m`: what it took past zero. */
const BELOW_ZERO = sql`greatest(0, greatest(0, -m.qty_after) - greatest(0, m.qty - m.qty_after))`;

type OversoldRow = {
  product_id: string;
  variant_id: string | null;
  location_id: string;
  times: string;
  units: string;
  value: string;
  uncosted: string;
  last_at: string;
  on_hand_now: string;
};

export const oversoldItems = defineReport({
  key: "oversold-items",
  params: z.object({ still: z.enum(["all", "now"]).default("all") }),
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const perItem = sql`
      with per as (
        select m.product_id, m.variant_id, m.location_id,
          count(*) as times,
          sum(${BELOW_ZERO}) as units,
          sum(case when m.unit_cost is not null then ${BELOW_ZERO} * m.unit_cost else 0 end) as value,
          sum(case when m.unit_cost is not null then 0 else 1 end) as uncosted,
          max(m.at) as last_at
        from stock_movements m
        where m.oversold and m.at >= ${start} and m.at < ${end} and ${branchWhere(viewer.scope, input.locationId, sql`m.location_id`)}
        group by m.product_id, m.variant_id, m.location_id
      )
      select per.*, coalesce(l.on_hand, 0) as on_hand_now
      from per
      left join stock_levels l on l.product_id = per.product_id and l.variant_id is not distinct from per.variant_id and l.location_id = per.location_id
      ${input.params.still === "now" ? sql`where coalesce(l.on_hand, 0) < 0` : sql``}`;
    const db = getDb();
    const [{ rows: raw }, { rows: totals }] = await Promise.all([
      db.execute<OversoldRow>(sql`
        select o.product_id, o.variant_id, o.location_id, o.times, o.units, o.value, o.uncosted, ${isoOf(sql`o.last_at`)} as last_at, o.on_hand_now
        from (${perItem}) o
        order by o.last_at desc, o.product_id collate "C", o.variant_id collate "C" nulls first, o.location_id collate "C"
        limit ${input.limit}`),
      db.execute<{ rows: string; times: string | null; units: string | null; value: string | null }>(sql`
        select count(*) as "rows", sum(o.times) as times, sum(o.units) as units, sum(o.value) as value from (${perItem}) o`),
    ]);
    const sums = num(totals[0]?.rows) > 0 ? totals[0]! : undefined;
    const [labels, branches] = await Promise.all([itemLabels(raw.map((row) => row.product_id)), locationNames(raw.map((row) => row.location_id))]);
    const cost = viewer.canViewCost;
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const period = `${input.period!.from}_${input.period!.to}`;
    const rows: ReportRow[] = raw.map((row) => {
      const onHandNow = num(row.on_hand_now);
      const item = new URLSearchParams({
        oversold: "1",
        productId: row.product_id,
        ...(row.variant_id ? { variantId: row.variant_id } : {}),
        location: row.location_id,
        date: period,
      });
      return {
        cells: {
          ...itemCells(labels, row.product_id, row.variant_id),
          branch: branches.get(row.location_id) ?? "",
          times: num(row.times),
          negativeUnits: roundQuantity(num(row.units)),
          lastOversoldAt: row.last_at,
          onHand: roundQuantity(onHandNow),
          ...(cost ? { value: money(num(row.value)), uncosted: num(row.uncosted) } : {}),
        },
        href: `/inventory/movements?${item.toString()}`,
        style: onHandNow < 0 ? "warning" : undefined,
      };
    });
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "times", kind: "number" },
      { key: "negativeUnits", kind: "number" },
      { key: "lastOversoldAt", kind: "datetime" },
      { key: "onHand", kind: "number" },
      ...(cost ? ([{ key: "value", kind: "money" }, { key: "uncosted", kind: "number" }] as ReportColumn[]) : []),
    ];
    return {
      ...resultFrame("oversold-items", input, viewer, clock),
      columns,
      rows,
      totals: sums
        ? { times: num(sums.times), negativeUnits: roundQuantity(num(sums.units)), ...(cost ? { value: money(num(sums.value)) } : {}) }
        : null,
      notes: [{ key: "reports.notes.oversold" }],
      totalRows: num(sums?.rows),
    };
  },
});
