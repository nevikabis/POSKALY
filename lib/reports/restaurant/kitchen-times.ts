import { sql } from "drizzle-orm";

import { locationNames } from "@/lib/inventory/stock-db";
import { kitchenWaitLimits } from "@/lib/restaurant/restaurant-values";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "../inventory/inventory-report-sql";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportRow } from "../report-types";
import { minutes } from "./restaurant-report-sql";

/**
 * CG-03 (D-458): kitchen times. Per kitchen station, the order tickets fired in the period (by the branch's business
 * day the ticket carries, `rst_kitchen_tickets_number_key`'s leading columns), and how long they took:
 *
 * - fired to ready, over the tickets the kitchen display marked ready (a printer-only station's, or one served
 *   straight from the board, has no ready time and is left out of the times: Marked ready says how many were timed);
 * - ready to served, over those also marked served after they were ready;
 * - each as the average and the 90th percentile (nine tickets in ten were quicker), in minutes;
 * - Overdue: the tickets that took the kitchen display's "Late after" time (Settings → Restaurant, 20 minutes by default) or more to be ready;
 * - Voids: the void tickets the station was sent (items cancelled after they went to the kitchen).
 *
 * A ticket recalled from the pass keeps its latest ready and served times. The totals line is every station's.
 */

type StationRow = {
  station_id: string | null;
  station: string | null;
  location_id: string | null;
  total: boolean;
  tickets: string;
  timed: string;
  ready_avg: string | null;
  ready_p90: string | null;
  served_avg: string | null;
  served_p90: string | null;
  overdue: string;
  voids: string;
  refires: string;
};

export const kitchenTimes = defineReport({
  key: "kitchen-times",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    // POS-032: Settings → Restaurant's "Late after", the line the kitchen display paints a ticket late at.
    const overdue = kitchenWaitLimits(normalizeRestaurantSettings(((await getSettingsLean()) as { restaurant?: unknown }).restaurant).kitchenLateMinutes).late;
    const { rows: raw } = await getDb().execute<StationRow>(sql`
      with k as (
        select k.station_id, k.location_id, k.kind,
          case when k.kind = 'order' and k.ready_at >= k.fired_at then extract(epoch from (k.ready_at - k.fired_at)) / 60 end as to_ready,
          case when k.kind = 'order' and k.ready_at >= k.fired_at and k.served_at >= k.ready_at then extract(epoch from (k.served_at - k.ready_at)) / 60 end as to_served
        from rst_kitchen_tickets k
        where k.business_day >= ${period.from} and k.business_day <= ${period.to}
          and ${branchWhere(viewer.scope, input.locationId, sql`k.location_id`)}
      )
      select k.station_id, st.name as station, st.location_id, grouping(k.station_id) = 1 as total,
        count(*) filter (where k.kind = 'order') as tickets,
        count(k.to_ready) as timed,
        avg(k.to_ready) as ready_avg,
        percentile_cont(0.9) within group (order by k.to_ready) as ready_p90,
        avg(k.to_served) as served_avg,
        percentile_cont(0.9) within group (order by k.to_served) as served_p90,
        count(*) filter (where k.to_ready >= ${overdue}) as overdue,
        count(*) filter (where k.kind = 'void') as voids,
        -- CG-10 (D-460): re-fires counted apart, never in the times.
        count(*) filter (where k.kind = 'refire') as refires
      from k
      join rst_stations st on st.id = k.station_id
      group by grouping sets ((k.station_id, st.name, st.location_id), ())`);
    const figures = (row: StationRow): Record<string, ReportCell> => ({
      tickets: num(row.tickets),
      timedTickets: num(row.timed),
      readyAvg: row.ready_avg === null ? null : minutes(num(row.ready_avg)),
      readyP90: row.ready_p90 === null ? null : minutes(num(row.ready_p90)),
      servedAvg: row.served_avg === null ? null : minutes(num(row.served_avg)),
      servedP90: row.served_p90 === null ? null : minutes(num(row.served_p90)),
      overdue: num(row.overdue),
      voids: num(row.voids),
      refires: num(row.refires),
    });
    const parts = raw.filter((row) => !row.total);
    const whole = raw.find((row) => row.total);
    const branches = await locationNames(parts.map((row) => row.location_id));
    const rows: ReportRow[] = parts
      .map((row): ReportRow => ({
        cells: { station: row.station ?? "", branch: branches.get(String(row.location_id)) ?? "", ...figures(row) },
        ...(num(row.overdue) > 0 ? { style: "warning" as const } : {}),
      }))
      .sort(
        (a, b) =>
          Number(b.cells.tickets) - Number(a.cells.tickets) ||
          String(a.cells.branch).localeCompare(String(b.cells.branch)) ||
          String(a.cells.station).localeCompare(String(b.cells.station)),
      );
    const columns: ReportColumn[] = [
      { key: "station", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "tickets", kind: "number" },
      { key: "timedTickets", kind: "number" },
      { key: "readyAvg", kind: "number" },
      { key: "readyP90", kind: "number" },
      { key: "servedAvg", kind: "number" },
      { key: "servedP90", kind: "number" },
      { key: "overdue", kind: "number" },
      { key: "voids", kind: "number" },
      { key: "refires", kind: "number" },
    ];
    return {
      ...resultFrame("kitchen-times", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && rows.length > 0 ? figures(whole) : null,
      notes: [{ key: "reports.notes.kitchenTimes", values: { minutes: overdue } }],
      totalRows: rows.length,
    };
  },
});
