import "server-only";

import { and, asc, desc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { addDays, businessDay, dayStart } from "@/lib/dates/business-time";
import { hourlyValue, rateOn } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeeAdvanceRecoveries, employeeAdvances, employeePayRates, employees } from "@/lib/pg/schema";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportNote, ReportRow } from "@/lib/reports/report-types";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";
import { entryWorkedMinutes, hoursOf, type AttendanceBreak } from "@/lib/reports/hr/attendance-facts";
import { canViewPay, peopleCondition, reportPeople, timeEntriesOf } from "@/lib/reports/hr/hr-report-data";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The HR group's reports with pay in them (docs/HRM_PLAN.md §4.16, W2-D):
 * labour against sales, and the advances still open. Pay figures leave the
 * server only with `hr.view_pay` (P4): labour against sales still opens
 * without it, with its hours and no cost; the advances report needs it to
 * open at all (the catalogue).
 */

const MINUTE = 60_000;

/** The hour and day an instant shows on a clock, and the minutes to its next hour. */
function wallHour(instant: Date, timeZone: string): { day: string; hour: number; toNextHour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const intoHour = read("minute") * MINUTE + read("second") * 1000 + instant.getMilliseconds();
  return { day: businessDay(instant, timeZone), hour: read("hour"), toNextHour: 60 * MINUTE - intoHour };
}

/**
 * The time an entry was at work, split by the hour of the clock (the breaks
 * taken out), in milliseconds per "<day>:<hour>". A report scales these to the
 * entry's counted minutes, so the hours add up to the day's.
 */
export function presenceByHour(span: { from: Date; to: Date; breaks: readonly AttendanceBreak[] }, timeZone: string): Map<string, number> {
  const pieces: Array<{ from: number; to: number }> = [{ from: span.from.getTime(), to: span.to.getTime() }];
  for (const pause of span.breaks) {
    const start = pause.startsAt.getTime();
    const end = (pause.endsAt ?? span.to).getTime();
    for (let index = pieces.length - 1; index >= 0; index -= 1) {
      const piece = pieces[index]!;
      if (end <= piece.from || start >= piece.to) continue;
      pieces.splice(index, 1, ...[{ from: piece.from, to: start }, { from: end, to: piece.to }].filter((part) => part.to > part.from));
    }
  }
  const buckets = new Map<string, number>();
  for (const piece of pieces) {
    for (let at = piece.from; at < piece.to; ) {
      const wall = wallHour(new Date(at), timeZone);
      const until = Math.min(piece.to, at + wall.toNextHour);
      const key = `${wall.day}:${wall.hour}`;
      buckets.set(key, (buckets.get(key) ?? 0) + (until - at));
      at = until;
    }
  }
  return buckets;
}

/** Sales, hours worked and labour cost by branch and day, or branch, day and hour. */
export const hrLabourVsSales = defineReport({
  key: "hr-labour-vs-sales",
  params: z.object({ groupBy: z.enum(["day", "hour"]).default("day") }),
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const byHour = input.params.groupBy === "hour";
    const showPay = canViewPay(viewer);
    const showSales = hasPermission(viewer.permissions, "reports.sales");
    const settings = normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr);
    const people = await reportPeople(viewer, input.locationId, { from, to });
    const personOf = new Map(people.map((person) => [person.id, person]));
    const ids = people.map((person) => person.id);
    const [entries, rates, facts] = await Promise.all([
      timeEntriesOf(viewer, input.locationId, ids, from, to),
      showPay && ids.length
        ? getDb()
            .select({ employeeId: employeePayRates.employeeId, effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
            .from(employeePayRates)
            .where(inArray(employeePayRates.employeeId, ids))
        : [],
      showSales
        ? foldSaleFactsBy({ period: { from, to }, timezone: clock.timezone, locationId: input.locationId }, viewer, [byHour ? "branch-day-hour" : "branch-day"], clock.currency)
        : null,
    ]);
    const ratesOf = new Map<string, typeof rates>();
    for (const rate of rates) ratesOf.set(rate.employeeId, [...(ratesOf.get(rate.employeeId) ?? []), rate]);

    const rowsByKey = new Map<string, { locationId: string; day: string; hour: number | null; net: number; minutes: number; cost: number }>();
    const cell = (locationId: string, day: string, hour: number | null) => {
      const key = `${locationId}:${day}${hour === null ? "" : `:${hour}`}`;
      let row = rowsByKey.get(key);
      if (!row) rowsByKey.set(key, (row = { locationId, day, hour, net: 0, minutes: 0, cost: 0 }));
      return row;
    };
    for (const entry of entries) {
      const minutes = entryWorkedMinutes(entry, settings);
      if (minutes === 0) continue;
      const person = personOf.get(entry.employeeId);
      const rate = rateOn(ratesOf.get(entry.employeeId) ?? [], entry.day);
      const perHour = rate && person ? hourlyValue(rate, { weeklyHours: settings.weeklyHours, workDaysPerWeek: person.workDays.length }) : 0;
      const cost = (minutes / 60) * perHour;
      if (!byHour) {
        const row = cell(entry.locationId, entry.day, null);
        row.minutes += minutes;
        row.cost += cost;
        continue;
      }
      const buckets = presenceByHour({ from: entry.clockInAt, to: entry.clockOutAt!, breaks: entry.breaks }, clock.timezone);
      const present = [...buckets.values()].reduce((total, value) => total + value, 0);
      if (present <= 0) continue;
      for (const [key, value] of buckets) {
        const [day, hour] = key.split(":");
        const row = cell(entry.locationId, day!, Number(hour));
        row.minutes += (minutes * value) / present;
        row.cost += (cost * value) / present;
      }
    }
    for (const fact of facts ? (byHour ? facts["branch-day-hour"] : facts["branch-day"]) : []) {
      const [locationId, day, hour] = String(fact.key).split(":");
      if (!locationId || !day) continue;
      cell(locationId, day, byHour ? Number(hour) : null).net += fact.net;
    }

    const branches = await locationNames([...rowsByKey.values()].map((row) => row.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const ordered = [...rowsByKey.values()].sort(
      (a, b) => a.day.localeCompare(b.day) || (branches.get(a.locationId) ?? "").localeCompare(branches.get(b.locationId) ?? "") || (a.hour ?? 0) - (b.hour ?? 0),
    );
    const percent = (cost: number, net: number) => (net > 0 ? Math.round((cost / net) * 10000) / 100 : null);
    const perHour = (net: number, minutes: number) => (minutes > 0 ? money(net / (minutes / 60)) : null);
    const rows: ReportRow[] = ordered.map((row) => ({
      cells: {
        branch: branches.get(row.locationId) ?? "",
        day: row.day,
        ...(byHour ? { hour: row.hour } : {}),
        ...(showSales ? { net: money(row.net) } : {}),
        hoursWorked: hoursOf(row.minutes),
        ...(showPay ? { labourCost: money(row.cost) } : {}),
        ...(showPay && showSales ? { labourPercent: percent(row.cost, row.net) } : {}),
        ...(showSales ? { salesPerHour: perHour(row.net, row.minutes) } : {}),
      },
    }));
    const sum = (pick: (row: (typeof ordered)[number]) => number) => ordered.reduce((total, row) => total + pick(row), 0);
    const [net, minutes, cost] = [sum((row) => row.net), sum((row) => row.minutes), sum((row) => row.cost)];
    const columns: ReportColumn[] = [
      { key: "branch", kind: "text" },
      { key: "day", kind: "day" },
      ...(byHour ? [{ key: "hour", kind: "hour" as const }] : []),
      ...(showSales ? [{ key: "net", kind: "money" as const }] : []),
      { key: "hoursWorked", kind: "number" },
      ...(showPay ? [{ key: "labourCost", kind: "money" as const }] : []),
      ...(showPay && showSales ? [{ key: "labourPercent", kind: "percent" as const }] : []),
      ...(showSales ? [{ key: "salesPerHour", kind: "money" as const }] : []),
    ];
    const notes: ReportNote[] = [{ key: "reports.notes.hrLabourVsSales" }];
    if (byHour) notes.push({ key: "reports.notes.hours", values: { timezone: clock.timezone } });
    if (!showPay) notes.push({ key: "reports.notes.hrLabourNoPay" });
    if (!showSales) notes.push({ key: "reports.notes.hrLabourNoSales" });
    return {
      ...resultFrame("hr-labour-vs-sales", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? {
            ...(showSales ? { net: money(net) } : {}),
            hoursWorked: hoursOf(minutes),
            ...(showPay ? { labourCost: money(cost) } : {}),
            ...(showPay && showSales ? { labourPercent: percent(cost, net) } : {}),
            ...(showSales ? { salesPerHour: perHour(net, minutes) } : {}),
          }
        : null,
      notes,
      totalRows: rows.length,
    };
  },
});

/**
 * The advances still open on a day (P27): given by then and not fully
 * recovered by then, from pay, paid back in cash, or written off. An advance
 * or a recovery reversed is left out from the day it was reversed, so a past
 * day reads the advances as they stood.
 */
export const hrAdvances = defineReport({
  key: "hr-advances",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const day = input.asOf ?? clock.today;
    const dayOver = dayStart(addDays(day, 1), clock.timezone);
    const db = getDb();
    const given = await db
      .select({
        _id: employeeAdvances._id,
        number: employeeAdvances.number,
        employeeId: employeeAdvances.employeeId,
        name: employees.name,
        code: employees.code,
        homeLocationId: employees.homeLocationId,
        day: employeeAdvances.day,
        amount: employeeAdvances.amount,
        recovery: employeeAdvances.recovery,
      })
      .from(employeeAdvances)
      .innerJoin(employees, eq(employees._id, employeeAdvances.employeeId))
      .where(
        and(
          peopleCondition(viewer, input.locationId),
          lte(employeeAdvances.day, day),
          or(isNull(employeeAdvances.reversedAt), gt(employeeAdvances.reversedAt, dayOver)),
        ),
      )
      .orderBy(desc(employeeAdvances.day), desc(employeeAdvances._id));
    const recoveries = given.length
      ? await db
          .select({ advanceId: employeeAdvanceRecoveries.advanceId, source: employeeAdvanceRecoveries.source, amount: employeeAdvanceRecoveries.amount })
          .from(employeeAdvanceRecoveries)
          .where(
            and(
              inArray(employeeAdvanceRecoveries.advanceId, given.map((advance) => advance._id)),
              lte(employeeAdvanceRecoveries.day, day),
              or(eq(employeeAdvanceRecoveries.status, "posted"), gt(employeeAdvanceRecoveries.reversedAt, dayOver)),
            ),
          )
          .orderBy(asc(employeeAdvanceRecoveries.seq))
      : [];
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const back = new Map<string, { recovered: number; writtenOff: number }>();
    for (const recovery of recoveries) {
      const sum = back.get(recovery.advanceId) ?? { recovered: 0, writtenOff: 0 };
      if (recovery.source === "write_off") sum.writtenOff += recovery.amount;
      else sum.recovered += recovery.amount;
      back.set(recovery.advanceId, sum);
    }
    const branches = await locationNames(given.map((advance) => advance.homeLocationId));
    const open = given
      .map((advance) => {
        const sum = back.get(advance._id) ?? { recovered: 0, writtenOff: 0 };
        return { advance, ...sum, outstanding: money(advance.amount - sum.recovered - sum.writtenOff) };
      })
      .filter((row) => row.outstanding > 0);
    const rows: ReportRow[] = open.map(({ advance, recovered, writtenOff, outstanding }) => ({
      cells: {
        number: advance.number,
        employee: advance.name,
        employeeCode: advance.code,
        branch: branches.get(advance.homeLocationId) ?? "",
        day: advance.day,
        amount: money(advance.amount),
        recoveredAmount: money(recovered),
        writtenOff: money(writtenOff),
        outstanding,
        recovery: `reports.values.hrRecovery_${advance.recovery}`,
      },
      translate: ["recovery"],
      href: `/hr/employees/${advance.employeeId}`,
    }));
    const total = (pick: (row: (typeof open)[number]) => number) => money(open.reduce((sum, row) => sum + pick(row), 0));
    return {
      ...resultFrame("hr-advances", input, viewer, clock),
      asOf: day,
      columns: [
        { key: "number", kind: "text" },
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "day", kind: "day" },
        { key: "amount", kind: "money" },
        { key: "recoveredAmount", kind: "money" },
        { key: "writtenOff", kind: "money" },
        { key: "outstanding", kind: "money" },
        { key: "recovery", kind: "text" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? {
            amount: total((row) => row.advance.amount),
            recoveredAmount: total((row) => row.recovered),
            writtenOff: total((row) => row.writtenOff),
            outstanding: total((row) => row.outstanding),
          }
        : null,
      notes: [{ key: "reports.notes.hrAdvances" }],
      totalRows: rows.length,
    };
  },
});
