import * as z from "zod";
import { sql } from "drizzle-orm";

import { addDays } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { num } from "../inventory/inventory-report-sql";
import { periodInstants } from "../report-context";
import { defineReport, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportNote, ReportRow } from "../report-types";
import { paidTabsQuery } from "./restaurant-report-sql";

/**
 * CG-03 (D-458): covers. Per business day (or per hour of the day): the guests the tabs paid in the period recorded,
 * the tabs, their net sales, the spend per cover and the average party.
 *
 * Every tab counts, at a table or not. A day is the day the tab was paid; an hour is the hour it was opened (when the
 * guests sat down), both in the business's time zone. A tab nobody entered guests for counts as a tab with no covers:
 * its sales are left out of the spend per cover and it is not a party in the average party. Every day of the period,
 * and every hour, is a row, a quiet one with zeros.
 */

type CoverRow = {
  key: string | null;
  total: boolean;
  tabs: string;
  parties: string;
  covers: string | null;
  net: string | null;
  net_with_guests: string | null;
};

export const covers = defineReport({
  key: "covers",
  params: z.object({ groupBy: z.enum(["day", "hour"]).default("day") }),
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const byHour = input.params.groupBy === "hour";
    const key = byHour
      ? sql`extract(hour from (f.opened_at at time zone ${clock.timezone}))::int::text`
      : sql`to_char((f.paid_at at time zone ${clock.timezone}), 'YYYY-MM-DD')`;
    const { rows: raw } = await getDb().execute<CoverRow>(sql`
      with tabs as (${paidTabsQuery(viewer.scope, input.locationId, start, end)})
      select g.key, grouping(g.key) = 1 as total,
        count(*) as tabs,
        count(*) filter (where g.guests is not null) as parties,
        sum(g.guests) as covers,
        sum(g.net) as net,
        sum(g.net) filter (where g.guests is not null) as net_with_guests
      from (select ${key} as key, f.guests, f.net from tabs f) g
      group by grouping sets ((g.key), ())`);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const figures = (row: CoverRow | undefined): Record<string, ReportCell> => {
      const coverCount = num(row?.covers);
      const parties = num(row?.parties);
      return {
        covers: coverCount,
        tabs: num(row?.tabs),
        net: money(num(row?.net)),
        spendPerCover: coverCount > 0 ? money(num(row?.net_with_guests) / coverCount) : null,
        partySize: parties > 0 ? Math.round((coverCount / parties) * 10) / 10 : null,
      };
    };
    const byKey = new Map(raw.filter((row) => !row.total).map((row) => [String(row.key), row]));
    const whole = raw.find((row) => row.total);
    const keys: string[] = [];
    if (byHour) for (let hour = 0; hour < 24; hour += 1) keys.push(String(hour));
    else for (let day = period.from; day <= period.to; day = addDays(day, 1)) keys.push(day);
    const rows: ReportRow[] = keys.map((each) => {
      const row = byKey.get(each);
      return { cells: { ...(byHour ? { hour: Number(each) } : { day: each }), ...figures(row) }, ...(row ? {} : { style: "muted" as const }) };
    });
    const columns: ReportColumn[] = [
      byHour ? { key: "hour", kind: "hour" } : { key: "day", kind: "day" },
      { key: "covers", kind: "number" },
      { key: "tabs", kind: "number" },
      { key: "net", kind: "money" },
      { key: "spendPerCover", kind: "money" },
      { key: "partySize", kind: "number" },
    ];
    const notes: ReportNote[] = [{ key: "reports.notes.covers" }];
    if (byHour) notes.push({ key: "reports.notes.hours", values: { timezone: clock.timezone } });
    return {
      ...resultFrame("covers", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && num(whole.tabs) > 0 ? figures(whole) : null,
      notes,
      totalRows: rows.length,
    };
  },
});
