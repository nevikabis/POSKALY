import * as z from "zod";
import { sql } from "drizzle-orm";

import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { getDb } from "@/lib/pg/client";
import { num } from "../inventory/inventory-report-sql";
import { periodInstants } from "../report-context";
import { defineReport, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportRow } from "../report-types";
import { paidTabsQuery } from "./restaurant-report-sql";

/**
 * CG-47 (D-500): sales by waiter and by section. Per waiter (the tab's waiter, `rst_tabs.server_id`), or per section (the
 * section its table was in when the tab opened or moved there, `rst_tabs.section_id`), the tabs paid in the period, their
 * covers, net sales, the average tab, the spend per cover and the tips; the totals line is every tab's.
 *
 * The tabs are the table turns' (restaurant-report-sql.ts `paidTabsQuery`): a tab is its sale rung up in the period, one
 * voided in it left out; net sales after discounts and before tax, without the service charge and the tip. A tab without
 * a waiter or a section is counted on its own row ("No waiter", "No section"). A waiter is named as they are now.
 */

type WaiterRow = {
  key: string | null;
  label: string | null;
  floor: string | null;
  location_id: string | null;
  total: boolean;
  tabs: string;
  covers: string | null;
  net: string | null;
  net_with_guests: string | null;
  tips: string | null;
};

export const waiterSales = defineReport({
  key: "waiter-sales",
  params: z.object({ groupBy: z.enum(["waiter", "section"]).default("waiter") }),
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const bySection = input.params.groupBy === "section";
    const groupKey = bySection ? sql`(f.section_id, sc.name, fl.name, f.location_id)` : sql`(f.server_id, st.name, f.location_id)`;
    const { rows: raw } = await getDb().execute<WaiterRow>(sql`
      with tabs as (${paidTabsQuery(viewer.scope, input.locationId, start, end)})
      select ${bySection ? sql`f.section_id` : sql`f.server_id`} as key, ${bySection ? sql`sc.name` : sql`st.name`} as label,
        ${bySection ? sql`fl.name` : sql`null::text`} as floor, f.location_id,
        grouping(f.location_id) = 1 as total,
        count(f.draft_id) as tabs,
        sum(f.guests) as covers,
        sum(f.net) as net,
        sum(f.net) filter (where f.guests is not null) as net_with_guests,
        sum(f.tip) as tips
      from tabs f
      left join users st on st.id = f.server_id
      left join rst_sections sc on sc.id = f.section_id
      left join rst_floors fl on fl.id = sc.floor_id
      group by grouping sets (${groupKey}, ())`);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const figures = (row: WaiterRow): Record<string, ReportCell> => {
      const tabs = num(row.tabs);
      const covers = num(row.covers);
      const net = money(num(row.net));
      return {
        tabs,
        covers,
        net,
        averageTab: tabs > 0 ? money(net / tabs) : null,
        spendPerCover: covers > 0 ? money(num(row.net_with_guests) / covers) : null,
        tips: money(num(row.tips)),
      };
    };
    const parts = raw.filter((row) => !row.total);
    const whole = raw.find((row) => row.total);
    const branches = await locationNames(parts.map((row) => row.location_id));
    const none = bySection ? "reports.values.noSection" : "reports.values.noWaiter";
    const rows: ReportRow[] = parts
      .map((row): ReportRow => {
        const named = row.key !== null && row.label !== null;
        return {
          cells: {
            ...(bySection ? { serviceSection: named ? row.label! : none, floor: row.floor ?? "" } : { waiter: named ? row.label! : none }),
            branch: branches.get(String(row.location_id)) ?? "",
            ...figures(row),
          },
          ...(named ? {} : { translate: [bySection ? "serviceSection" : "waiter"], style: "muted" as const }),
        };
      })
      // Most sold first; then by name and branch, so the order (and what a limit keeps) never depends on the database.
      .sort(
        (a, b) =>
          Number(b.cells.net) - Number(a.cells.net) ||
          String(a.cells.waiter ?? a.cells.serviceSection).localeCompare(String(b.cells.waiter ?? b.cells.serviceSection)) ||
          String(a.cells.branch).localeCompare(String(b.cells.branch)),
      );
    const columns: ReportColumn[] = [
      ...(bySection ? [{ key: "serviceSection", kind: "text" } as const, { key: "floor", kind: "text" } as const] : [{ key: "waiter", kind: "text" } as const]),
      { key: "branch", kind: "text" },
      { key: "tabs", kind: "number" },
      { key: "covers", kind: "number" },
      { key: "net", kind: "money" },
      { key: "averageTab", kind: "money" },
      { key: "spendPerCover", kind: "money" },
      { key: "tips", kind: "money" },
    ];
    return {
      ...resultFrame("waiter-sales", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && rows.length > 0 ? figures(whole) : null,
      notes: [{ key: "reports.notes.waiterSales" }],
      totalRows: rows.length,
    };
  },
});
