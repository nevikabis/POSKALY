import "server-only";

import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "@/lib/reports/inventory/inventory-report-sql";
import { periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * How stock moved in the period, by kind of movement (sold, returned,
 * received, sent back to suppliers, adjusted, counted, transferred, opening):
 * how many movements, the units in and out, and — for a viewer who may see
 * cost — the value at each movement's own unit cost (a movement whose cost
 * was never known is counted in units only). Read from the ledger's
 * movements, the one source stock levels are summed from. Each movement is
 * one line in Inventory → Movements.
 */

type Raw = { kind: string; movements: string; units_in: string; units_out: string; value_in: string; value_out: string; uncosted: string };

export const stockMovements = defineReport({
  key: "stock-movements",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const value = sql`case when m.unit_cost is not null then m.qty * m.unit_cost else 0 end`;
    const { rows: found } = await getDb().execute<Raw>(sql`
      select m.kind,
        count(*) as movements,
        sum(case when m.qty > 0 then m.qty else 0 end) as units_in,
        sum(case when m.qty < 0 then -m.qty else 0 end) as units_out,
        sum(case when m.qty > 0 then ${value} else 0 end) as value_in,
        sum(case when m.qty < 0 then -(${value}) else 0 end) as value_out,
        sum(case when m.unit_cost is not null then 0 else 1 end) as uncosted
      from stock_movements m
      where ${branchWhere(viewer.scope, input.locationId, sql`m.location_id`)} and m.at >= ${start} and m.at < ${end}
      group by m.kind
      order by movements desc, m.kind collate "C"`);
    const raw = found.map((row) => ({
      _id: row.kind,
      movements: num(row.movements),
      unitsIn: num(row.units_in),
      unitsOut: num(row.units_out),
      valueIn: num(row.value_in),
      valueOut: num(row.value_out),
      uncosted: num(row.uncosted),
    }));
    const cost = viewer.canViewCost;
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const rows: ReportRow[] = raw.map((row) => ({
      cells: {
        kind: `inventory.kinds.${row._id}`,
        movements: row.movements,
        unitsIn: roundQuantity(row.unitsIn),
        unitsOut: roundQuantity(row.unitsOut),
        ...(cost ? { valueIn: money(row.valueIn), valueOut: money(row.valueOut), uncosted: row.uncosted } : {}),
      },
      translate: ["kind"],
      href: `/inventory/movements?kind=${row._id}`,
    }));
    const sum = (key: Exclude<keyof (typeof raw)[number], "_id">) => raw.reduce((total, row) => total + row[key], 0);
    const columns: ReportColumn[] = [
      { key: "kind", kind: "text" },
      { key: "movements", kind: "number" },
      { key: "unitsIn", kind: "number" },
      { key: "unitsOut", kind: "number" },
      ...(cost ? ([{ key: "valueIn", kind: "money" }, { key: "valueOut", kind: "money" }, { key: "uncosted", kind: "number" }] as ReportColumn[]) : []),
    ];
    return {
      ...resultFrame("stock-movements", input, viewer, clock),
      columns,
      rows,
      totals: {
        movements: sum("movements"),
        unitsIn: roundQuantity(sum("unitsIn")),
        unitsOut: roundQuantity(sum("unitsOut")),
        ...(cost ? { valueIn: money(sum("valueIn")), valueOut: money(sum("valueOut")), uncosted: sum("uncosted") } : {}),
      },
      notes: [{ key: "reports.notes.movements" }],
      totalRows: rows.length,
    };
  },
});
