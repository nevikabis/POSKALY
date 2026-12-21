import "server-only";

import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { addDays } from "@/lib/dates/business-time";
import { shiftSpan } from "@/lib/hr/availability-rules";
import { daysBetween, hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import { hourAverages, peopleNeeded, peopleOn, sampleDays, type HourFact } from "@/lib/hr/staffing-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { hrHolidays, hrShifts } from "@/lib/pg/schema";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportResult, ReportRow } from "@/lib/reports/report-types";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Staffing against need (docs/HRM2_PLAN.md §4.17, §4.21): for each day of the
 * period at each branch, hour by hour, the people the sales say it needs
 * (lib/hr/staffing-rules.ts, as the row above the roster counts them: the
 * same weekday of the weeks before that day and never after yesterday,
 * holidays left out, on the branch's clock) against the people on the
 * published roster. By day, the hours add up: person-hours needed, rostered
 * and short. Sales and bills leave the server only with `sales.view`.
 */

type DayFigures = { needed: number; rostered: number; short: number; hoursShort: number };

export const hrStaffingNeed = defineReport({
  key: "hr-staffing",
  params: z.object({ groupBy: z.enum(["day", "hour"]).default("day") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const byHour = input.params.groupBy === "hour";
    const settings = await getSettingsLean();
    const rates = normalizeHrSettings((settings as { hr?: unknown }).hr).staffing;
    const showSales = hasPermission(viewer.permissions, "sales.view");
    const branches = (await visibleBranches(viewer.scope)).filter((branch) => !input.locationId || branch._id === input.locationId.toLowerCase());
    const days = daysBetween(from, to);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const rows: ReportRow[] = [];
    const all: DayFigures = { needed: 0, rostered: 0, short: 0, hoursShort: 0 };

    for (const branch of branches) {
      const timeZone = await branchTimeZone(branch._id, settings as { general?: { timezone?: unknown } });
      const today = hrDay(clock.now, timeZone);
      const samples = new Map(days.map((day) => [day, sampleDays(day, rates.weeks, addDays(day < today ? day : today, -1))]));
      const sampled = [...samples.values()].flat().sort();
      if (sampled.length === 0) continue;
      const [folds, holidayRows, shiftRows] = await Promise.all([
        foldSaleFactsBy({ period: { from: sampled[0]!, to: sampled[sampled.length - 1]! }, timezone: timeZone, locationId: branch._id }, viewer, ["branch-day-hour"], clock.currency),
        getDb()
          .select({ day: hrHolidays.day })
          .from(hrHolidays)
          .where(and(gte(hrHolidays.day, sampled[0]!), lte(hrHolidays.day, to), or(isNull(hrHolidays.locationId), eq(hrHolidays.locationId, branch._id)))),
        getDb()
          .select({ day: hrShifts.day, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
          .from(hrShifts)
          .where(and(eq(hrShifts.locationId, branch._id), eq(hrShifts.status, "published"), gte(hrShifts.day, addDays(from, -1)), lte(hrShifts.day, to))),
      ]);
      const facts: HourFact[] = [];
      for (const row of folds["branch-day-hour"]) {
        const [, day, hour] = String(row.key).split(":");
        if (!day || hour === undefined) continue;
        facts.push({ day, hour: Number(hour), net: row.net, bills: row.sales });
      }
      const holidays = new Set(holidayRows.map((row) => row.day));
      const spans = shiftRows.map((row) => ({ day: row.day, ...shiftSpan(row, timeZone) }));

      for (const day of days) {
        const averages = new Map(hourAverages({ day, samples: samples.get(day)!, holidays, facts }).hours.map((entry) => [entry.hour, entry]));
        const figures: DayFigures = { needed: 0, rostered: 0, short: 0, hoursShort: 0 };
        for (let hour = 0; hour < 24; hour += 1) {
          const average = averages.get(hour) ?? { hour, net: 0, bills: 0 };
          const needed = peopleNeeded(average, rates);
          const on = peopleOn(spans, day, hour);
          if (needed === 0 && on === 0) continue;
          const short = Math.max(0, needed - on);
          for (const sums of [figures, all]) {
            sums.needed += needed;
            sums.rostered += on;
            sums.short += short;
            if (short > 0) sums.hoursShort += 1;
          }
          if (byHour) {
            rows.push({
              cells: {
                branch: branch.name,
                day,
                hour,
                peopleNeeded: needed,
                peopleRostered: on,
                peopleShort: short,
                ...(showSales ? { averageSales: money(average.net), averageBills: Math.round(average.bills * 10) / 10 } : {}),
              },
              style: short > 0 ? "warning" : undefined,
            });
          }
        }
        if (!byHour && (figures.needed > 0 || figures.rostered > 0)) {
          rows.push({
            cells: { branch: branch.name, day, personHoursNeeded: figures.needed, personHoursRostered: figures.rostered, personHoursShort: figures.short, hoursShort: figures.hoursShort },
            style: figures.short > 0 ? "warning" : undefined,
          });
        }
      }
    }

    const columns: ReportColumn[] = byHour
      ? [
          { key: "branch", kind: "text" },
          { key: "day", kind: "day" },
          { key: "hour", kind: "hour" },
          { key: "peopleNeeded", kind: "number" },
          { key: "peopleRostered", kind: "number" },
          { key: "peopleShort", kind: "number" },
          ...(showSales
            ? [
                { key: "averageSales", kind: "money" as const },
                { key: "averageBills", kind: "number" as const },
              ]
            : []),
        ]
      : [
          { key: "branch", kind: "text" },
          { key: "day", kind: "day" },
          { key: "personHoursNeeded", kind: "number" },
          { key: "personHoursRostered", kind: "number" },
          { key: "personHoursShort", kind: "number" },
          { key: "hoursShort", kind: "number" },
        ];
    return {
      ...resultFrame("hr-staffing", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? byHour
          ? { peopleShort: all.short }
          : { personHoursNeeded: all.needed, personHoursRostered: all.rostered, personHoursShort: all.short, hoursShort: all.hoursShort }
        : null,
      notes: [
        { key: "reports.notes.hrStaffing", values: { weeks: rates.weeks, minimum: rates.minimumPeople } },
        ...(rates.salesPerPersonHour === null && rates.billsPerPersonHour === null ? [{ key: "reports.notes.hrStaffingNoRates" }] : []),
        ...(byHour && !showSales ? [{ key: "reports.notes.hrStaffingNoSales" }] : []),
      ],
      totalRows: rows.length,
    };
  },
});
