import * as z from "zod";
import { sql } from "drizzle-orm";

import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "../inventory/inventory-report-sql";
import { periodInstants } from "../report-context";
import { defineReport, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportRow } from "../report-types";
import { daysBegun, minutes, paidTabsQuery } from "./restaurant-report-sql";

/**
 * CG-03 (D-458): table turns. Per table (or per floor), the tabs paid at it in the period, how long the guests sat
 * (the tab opened to paid), its covers, its net sales and the spend per cover, and how often it turned a day; the
 * totals line is the whole floor plan's.
 *
 * The tables are the branch's tables in use, and any table no longer in use that had a tab paid in the period: a
 * table that turned nothing shows with zeros. Turns a day are the tabs over the tables over the period's days that
 * have begun (this month read on its 10th divides by 10). A tab without a table (eaten in at no table, a pickup) is
 * not here; the covers report counts it. Averages are over the tabs (seated time) or the covers (spend), never an
 * average of the rows' averages.
 */

type TurnRow = {
  key: string | null;
  label: string | null;
  floor: string | null;
  location_id: string | null;
  total: boolean;
  tables: string;
  tabs: string;
  seated_seconds: string | null;
  covers: string | null;
  net: string | null;
  net_with_guests: string | null;
};

export const tableTurns = defineReport({
  key: "table-turns",
  params: z.object({ groupBy: z.enum(["table", "floor"]).default("table") }),
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const byFloor = input.params.groupBy === "floor";
    // One row per table or floor and the whole floor plan's (grouping sets), in one read.
    const groupKey = byFloor ? sql`(tb.floor_id, fl.name, tb.location_id)` : sql`(tb.id, tb.name, fl.name, tb.location_id)`;
    const { rows: raw } = await getDb().execute<TurnRow>(sql`
      with tabs as (${paidTabsQuery(viewer.scope, input.locationId, start, end)}),
      tb as (
        select x.id, x.name, x.floor_id, x.location_id
        from rst_tables x
        where ${branchWhere(viewer.scope, input.locationId, sql`x.location_id`)}
          and (x.is_active or x.id in (select table_id from tabs where table_id is not null))
      )
      select ${byFloor ? sql`tb.floor_id` : sql`tb.id`} as key, ${byFloor ? sql`fl.name` : sql`tb.name`} as label, fl.name as floor, tb.location_id,
        grouping(tb.location_id) = 1 as total,
        count(distinct tb.id) as tables,
        count(f.draft_id) as tabs,
        sum(greatest(0, extract(epoch from (f.paid_at - f.opened_at)))) as seated_seconds,
        sum(f.guests) as covers,
        sum(f.net) as net,
        sum(f.net) filter (where f.guests is not null) as net_with_guests
      from tb
      join rst_floors fl on fl.id = tb.floor_id
      left join tabs f on f.table_id = tb.id
      group by grouping sets (${groupKey}, ())`);
    const days = daysBegun(period, clock.today);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const figures = (row: TurnRow): Record<string, ReportCell> => {
      const tables = num(row.tables);
      const tabs = num(row.tabs);
      const covers = num(row.covers);
      return {
        ...(byFloor ? { tables } : {}),
        tabs,
        turnsPerDay: tables > 0 ? Math.round((tabs / tables / days) * 100) / 100 : 0,
        avgSeatedMinutes: tabs > 0 ? minutes(num(row.seated_seconds) / tabs / 60) : null,
        covers,
        net: money(num(row.net)),
        spendPerCover: covers > 0 ? money(num(row.net_with_guests) / covers) : null,
      };
    };
    const parts = raw.filter((row) => !row.total);
    const whole = raw.find((row) => row.total);
    const branches = await locationNames(parts.map((row) => row.location_id));
    const rows: ReportRow[] = parts
      .map((row): ReportRow => ({
        cells: {
          ...(byFloor ? {} : { table: row.label ?? "" }),
          floor: row.floor ?? "",
          branch: branches.get(String(row.location_id)) ?? "",
          ...figures(row),
        },
        ...(num(row.tabs) === 0 ? { style: "muted" as const } : {}),
      }))
      // Busiest first; then by branch, floor and table, so the order (and what a limit keeps) never depends on the database.
      .sort(
        (a, b) =>
          Number(b.cells.tabs) - Number(a.cells.tabs) ||
          String(a.cells.branch).localeCompare(String(b.cells.branch)) ||
          String(a.cells.floor).localeCompare(String(b.cells.floor)) ||
          String(a.cells.table ?? "").localeCompare(String(b.cells.table ?? ""), undefined, { numeric: true }),
      );
    const columns: ReportColumn[] = [
      ...(byFloor ? [] : [{ key: "table", kind: "text" } as const]),
      { key: "floor", kind: "text" },
      { key: "branch", kind: "text" },
      ...(byFloor ? [{ key: "tables", kind: "number" } as const] : []),
      { key: "tabs", kind: "number" },
      { key: "turnsPerDay", kind: "number" },
      { key: "avgSeatedMinutes", kind: "number" },
      { key: "covers", kind: "number" },
      { key: "net", kind: "money" },
      { key: "spendPerCover", kind: "money" },
    ];
    return {
      ...resultFrame("table-turns", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && rows.length > 0 ? figures(whole) : null,
      notes: [{ key: "reports.notes.tableTurns", values: { days } }],
      totalRows: rows.length,
    };
  },
});
