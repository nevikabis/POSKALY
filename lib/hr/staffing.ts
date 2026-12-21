import "server-only";

import { and, eq, gte, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { assertLocationAccess, scopeOf } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { invalidValueError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";
import { addDays } from "@/lib/dates/business-time";
import { shiftSpan } from "@/lib/hr/availability-rules";
import { hrDay, weekDays } from "@/lib/hr/hr-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import { hourAverages, peopleNeeded, peopleOn, sampleDays, type HourFact, type SpanOnDay } from "@/lib/hr/staffing-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { hrHolidays, hrShifts } from "@/lib/pg/schema";
import { reportClock } from "@/lib/reports/report-context";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * How many people the roster needs (docs/HRM2_PLAN.md §4.17, Q25): above the
 * roster, hour by hour, "needed / on". A suggestion only: it never makes a
 * shift.
 *
 * - The sales come from the same facts as Reports → Sales by hour
 *   (lib/reports/sales/sale-facts.ts, grouped by branch, day and hour), read
 *   on the **branch's** clock, for the same weekday of the `weeks` weeks
 *   before the week shown and never after yesterday; holidays left out
 *   (staffing-rules.ts does the sums).
 * - Without `sales.view` only the counts leave the server: no sales figure
 *   and no number of bills.
 * - "On" counts the shifts the viewer sees on the roster (drafts too for a
 *   manager), cancelled ones never.
 */

export interface StaffingViewer {
  id: string;
  isOwner: boolean;
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
}

export interface StaffingHour {
  hour: number;
  needed: number;
  on: number;
  /** The average net sales of the hour; only with `sales.view`. */
  sales?: number;
  /** The average bills of the hour; only with `sales.view`. */
  bills?: number;
}

export interface StaffingDay {
  day: string;
  /** This day is a holiday at the branch (its name). */
  holiday: string | null;
  /** How many past days the average is over (0: no history yet). */
  counted: number;
  hours: StaffingHour[];
}

export interface StaffingWeek {
  weekStart: string;
  timeZone: string;
  currency: string;
  weeks: number;
  showSales: boolean;
  /** No rate set: only the minimum is applied to open hours. */
  ratesSet: boolean;
  /** The hours shown, first to last: every hour any day needs someone or has someone on. */
  fromHour: number;
  toHour: number;
  days: StaffingDay[];
}

export async function staffingWeek(viewer: StaffingViewer, input: { locationId: string; week?: string }, now = new Date()): Promise<StaffingWeek> {
  if (!isValidId(input.locationId)) throw invalidValueError("locationId");
  const scope = scopeOf(viewer);
  assertLocationAccess(scope, input.locationId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const rates = hr.staffing;
  const timeZone = await branchTimeZone(input.locationId, settings);
  const today = hrDay(now, timeZone);
  const days = weekDays(input.week ?? today, hr.weekStartsOn);
  const lastDay = addDays(days[0]! < today ? days[0]! : today, -1);
  const samples = new Map(days.map((day) => [day, sampleDays(day, rates.weeks, lastDay)]));
  const allSamples = [...samples.values()].flat().sort();
  const from = allSamples[0]!;
  const to = allSamples[allSamples.length - 1]!;
  const clock = await reportClock(now);
  const showSales = hasPermission(viewer.permissions, "sales.view");
  const db = getDb();

  const [folds, holidayRows, shiftRows] = await Promise.all([
    foldSaleFactsBy({ period: { from, to }, timezone: timeZone, locationId: input.locationId }, { scope }, ["branch-day-hour"], clock.currency),
    db
      .select({ day: hrHolidays.day, name: hrHolidays.name })
      .from(hrHolidays)
      .where(
        and(
          or(and(gte(hrHolidays.day, from), lte(hrHolidays.day, to)), and(gte(hrHolidays.day, days[0]!), lte(hrHolidays.day, days[6]!))),
          or(isNull(hrHolidays.locationId), eq(hrHolidays.locationId, input.locationId)),
        ),
      ),
    db
      .select({ day: hrShifts.day, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
      .from(hrShifts)
      .where(
        and(
          eq(hrShifts.locationId, input.locationId),
          gte(hrShifts.day, addDays(days[0]!, -1)),
          lte(hrShifts.day, days[6]!),
          hasPermission(viewer.permissions, "hr.manage_roster") ? ne(hrShifts.status, "cancelled") : inArray(hrShifts.status, ["published"]),
        ),
      ),
  ]);

  const facts: HourFact[] = [];
  for (const row of folds["branch-day-hour"]) {
    const [, day, hour] = String(row.key).split(":");
    if (!day || hour === undefined) continue;
    facts.push({ day, hour: Number(hour), net: row.net, bills: row.sales });
  }
  const holidays = new Set(holidayRows.map((row) => row.day));
  const holidayName = new Map(holidayRows.map((row) => [row.day, row.name]));
  const spans: SpanOnDay[] = shiftRows.map((row) => ({ day: row.day, ...shiftSpan(row, timeZone) }));

  let fromHour = 24;
  let toHour = -1;
  const result: StaffingDay[] = days.map((day) => {
    const averages = hourAverages({ day, samples: samples.get(day)!, holidays, facts });
    const byHour = new Map(averages.hours.map((entry) => [entry.hour, entry]));
    const hours: StaffingHour[] = [];
    for (let hour = 0; hour < 24; hour += 1) {
      const average = byHour.get(hour) ?? { hour, net: 0, bills: 0 };
      const needed = peopleNeeded(average, rates);
      const on = peopleOn(spans, day, hour);
      if (needed > 0 || on > 0) {
        fromHour = Math.min(fromHour, hour);
        toHour = Math.max(toHour, hour);
      }
      hours.push({
        hour,
        needed,
        on,
        ...(showSales ? { sales: quantizeToCurrency(average.net, clock.currency), bills: Math.round(average.bills * 10) / 10 } : {}),
      });
    }
    return { day, holiday: holidayName.get(day) ?? null, counted: averages.counted, hours };
  });
  if (toHour < 0) {
    fromHour = 9;
    toHour = 17;
  }
  return {
    weekStart: days[0]!,
    timeZone,
    currency: clock.currency,
    weeks: rates.weeks,
    showSales,
    ratesSet: rates.salesPerPersonHour !== null || rates.billsPerPersonHour !== null,
    fromHour,
    toHour,
    days: result.map((entry) => ({ ...entry, hours: entry.hours.filter((hour) => hour.hour >= fromHour && hour.hour <= toHour) })),
  };
}
