import * as z from "zod";
import { inArray, sql } from "drizzle-orm";

import { locationNames } from "@/lib/inventory/stock-db";
import { getDb } from "@/lib/pg/client";
import { users as staff } from "@/lib/pg/schema";
import { branchWhere, num } from "../inventory/inventory-report-sql";
import { periodInstants } from "../report-context";
import { defineReport, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportRow } from "../report-types";
import { minutes } from "./restaurant-report-sql";

/**
 * CG-35 (D-469): delivery times. Per rider (or per branch), the delivery orders delivered in the period and how long they
 * took, and those that failed in it (and are still failed):
 *
 * - **Ordered to delivered**: from when the order was taken to when it was delivered; an order for later counts from when
 *   it went to the kitchen (its time less the branch's lead time, or sooner when sent sooner), so a day-ahead order is
 *   not a day late. The average and the 90th percentile (nine in ten were quicker), in minutes.
 * - **On the road**: from out for delivery to delivered (the rider's part), on average.
 * - **Late**: orders for later delivered after their time.
 *
 * Pickups are not deliveries and are left out. The totals line is every rider's (or branch's).
 */

type TimeRow = {
  key: string | null;
  location_id: string | null;
  total: boolean;
  delivered: string;
  failed: string;
  avg_minutes: string | null;
  p90_minutes: string | null;
  road_minutes: string | null;
  late: string;
};

export const deliveryTimes = defineReport({
  key: "delivery-times",
  params: z.object({ groupBy: z.enum(["rider", "branch"]).default("rider") }),
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const byBranch = input.params.groupBy === "branch";
    const key = byBranch ? sql`d.location_id` : sql`d.rider_id`;
    const { rows: raw } = await getDb().execute<TimeRow>(sql`
      with d as (
        select d.location_id, d.rider_id, d.status, d.delivered_at, d.out_at, d.scheduled_for,
          case when d.delivered_at is not null and d.delivered_at >= ${start} and d.delivered_at < ${end} then true else false end as delivered_here,
          case when d.scheduled_for is not null then coalesce(d.fired_at, d.fire_at) else d.created_at end as started_at
        from rst_deliveries d
        where d.kind = 'delivery'
          and ${branchWhere(viewer.scope, input.locationId, sql`d.location_id`)}
          and ((d.delivered_at >= ${start} and d.delivered_at < ${end}) or (d.status = 'failed' and d.failed_at >= ${start} and d.failed_at < ${end}))
      )
      select ${key} as key, ${byBranch ? sql`d.location_id` : sql`min(d.location_id)`} as location_id, grouping(${key}) = 1 as total,
        count(*) filter (where d.delivered_here) as delivered,
        count(*) filter (where d.status = 'failed') as failed,
        avg(greatest(0, extract(epoch from (d.delivered_at - d.started_at))) / 60) filter (where d.delivered_here) as avg_minutes,
        percentile_cont(0.9) within group (order by greatest(0, extract(epoch from (d.delivered_at - d.started_at))) / 60) filter (where d.delivered_here) as p90_minutes,
        avg(greatest(0, extract(epoch from (d.delivered_at - d.out_at))) / 60) filter (where d.delivered_here and d.out_at is not null) as road_minutes,
        count(*) filter (where d.delivered_here and d.scheduled_for is not null and d.delivered_at > d.scheduled_for) as late
      from d
      group by grouping sets ((${key}), ())`);
    const parts = raw.filter((row) => !row.total);
    const whole = raw.find((row) => row.total);
    const branches = await locationNames(parts.map((row) => row.location_id));
    const riderIds = byBranch ? [] : [...new Set(parts.map((row) => row.key).filter((id): id is string => Boolean(id)))];
    const riderNames = new Map(
      riderIds.length > 0 ? (await getDb().select({ id: staff.id, name: staff.name, email: staff.email }).from(staff).where(inArray(staff.id, riderIds))).map((row) => [row.id, row.name || row.email || ""]) : [],
    );
    const figures = (row: TimeRow): Record<string, ReportCell> => ({
      delivered: num(row.delivered),
      failed: num(row.failed),
      avgMinutes: row.avg_minutes === null ? null : minutes(num(row.avg_minutes)),
      p90Minutes: row.p90_minutes === null ? null : minutes(num(row.p90_minutes)),
      roadMinutes: row.road_minutes === null ? null : minutes(num(row.road_minutes)),
      late: num(row.late),
    });
    const rows: ReportRow[] = parts
      .map((row): ReportRow => {
        const noRider = !byBranch && !row.key;
        return {
          cells: byBranch
            ? { branch: branches.get(String(row.location_id)) ?? "", ...figures(row) }
            : { rider: noRider ? "reports.values.noRider" : (riderNames.get(String(row.key)) ?? ""), ...figures(row) },
          ...(noRider ? { translate: ["rider"] } : {}),
          ...(num(row.delivered) === 0 ? { style: "muted" as const } : {}),
        };
      })
      // Busiest first, then by name, so the order (and what a limit keeps) never depends on the database.
      .sort((a, b) => Number(b.cells.delivered) - Number(a.cells.delivered) || String(a.cells.rider ?? a.cells.branch).localeCompare(String(b.cells.rider ?? b.cells.branch)));
    const columns: ReportColumn[] = [
      byBranch ? { key: "branch", kind: "text" } : { key: "rider", kind: "text" },
      { key: "delivered", kind: "number" },
      { key: "failed", kind: "number" },
      { key: "avgMinutes", kind: "number", label: "reports.columns.orderedToDelivered" },
      { key: "p90Minutes", kind: "number", label: "reports.columns.orderedToDeliveredP90" },
      { key: "roadMinutes", kind: "number", label: "reports.columns.onTheRoad" },
      { key: "late", kind: "number", label: "reports.columns.lateOrders" },
    ];
    return {
      ...resultFrame("delivery-times", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && rows.length > 0 ? figures(whole) : null,
      notes: [{ key: "reports.notes.deliveryTimes" }],
      totalRows: rows.length,
    };
  },
});
