import "server-only";

import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { holidaysBetween } from "@/lib/hr/holidays";
import { leaveBalances } from "@/lib/hr/leave-requests";
import { countLeaveDays } from "@/lib/hr/leave-rules";
import { getDb } from "@/lib/pg/client";
import { hrLeaveRequests, hrLeaveTypes } from "@/lib/pg/schema";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { reportPeople } from "@/lib/reports/hr/hr-report-data";

/**
 * The HR group's leave reports (docs/HRM_PLAN.md §4.16, W2-D): each person's
 * balances on a day, from the leave ledger (W1-C's `leaveBalances`, so the
 * figures are the Leave page's), and the leave taken in a period.
 */

const fileOf = (id: string) => `/hr/employees/${id}`;
const half = (days: number) => Math.round(days * 2) / 2;

/** Each person's leave on a day, per type: granted, carried over, taken, adjusted, left and waiting. */
export const hrLeaveBalances = defineReport({
  key: "hr-leave-balances",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const day = input.asOf ?? clock.today;
    const [balances, types] = await Promise.all([
      leaveBalances({ day, location: input.locationId ?? undefined }, viewer),
      getDb().select({ _id: hrLeaveTypes._id, name: hrLeaveTypes.name, yearlyDays: hrLeaveTypes.yearlyDays }).from(hrLeaveTypes).orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt)),
    ]);
    const typeOf = new Map(types.map((type) => [type._id, type]));
    const rows: ReportRow[] = balances.flatMap((person) =>
      person.types.map((cell) => ({
        cells: {
          employee: person.employeeName,
          employeeCode: person.employeeCode,
          branch: person.locationName ?? "",
          leaveType: typeOf.get(cell.leaveTypeId)?.name ?? "",
          leaveGranted: half(cell.granted),
          leaveCarried: half(cell.carried),
          leaveTaken: half(cell.taken),
          leaveAdjusted: half(cell.adjusted),
          leaveBalance: cell.limited ? half(cell.balance) : null,
          leavePending: half(cell.pending),
        },
        href: fileOf(person.employeeId),
        style: cell.limited && cell.balance < 0 ? ("warning" as const) : undefined,
      })),
    );
    return {
      ...resultFrame("hr-leave-balances", input, viewer, clock),
      asOf: day,
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "leaveType", kind: "text" },
        { key: "leaveGranted", kind: "number" },
        { key: "leaveCarried", kind: "number" },
        { key: "leaveTaken", kind: "number" },
        { key: "leaveAdjusted", kind: "number" },
        { key: "leaveBalance", kind: "number" },
        { key: "leavePending", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.hrLeaveBalances" }],
      totalRows: rows.length,
    };
  },
});

/** Who took how much approved leave on the period's days, per type. */
export const hrLeaveTaken = defineReport({
  key: "hr-leave-taken",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { from, to } = input.period!;
    const people = await reportPeople(viewer, input.locationId, { from, to });
    const ids = people.map((person) => person.id);
    const db = getDb();
    const [requests, types, holidays] = await Promise.all([
      ids.length
        ? db
            .select({
              employeeId: hrLeaveRequests.employeeId,
              leaveTypeId: hrLeaveRequests.leaveTypeId,
              fromDay: hrLeaveRequests.fromDay,
              toDay: hrLeaveRequests.toDay,
              startsHalf: hrLeaveRequests.startsHalf,
              endsHalf: hrLeaveRequests.endsHalf,
            })
            .from(hrLeaveRequests)
            .where(and(inArray(hrLeaveRequests.employeeId, ids), eq(hrLeaveRequests.status, "approved"), lte(hrLeaveRequests.fromDay, to), gte(hrLeaveRequests.toDay, from)))
        : [],
      db.select({ _id: hrLeaveTypes._id, name: hrLeaveTypes.name, position: hrLeaveTypes.position }).from(hrLeaveTypes),
      holidaysBetween(db, from, to),
    ]);
    const typeOf = new Map(types.map((type) => [type._id, type]));
    const taken = new Map<string, { requests: number; days: number }>();
    for (const request of requests) {
      const owner = people.find((person) => person.id === request.employeeId)!;
      // Only the period's part of a request that runs past either end, its half days kept where they fall.
      const days = countLeaveDays({
        from: request.fromDay < from ? from : request.fromDay,
        to: request.toDay > to ? to : request.toDay,
        startsHalf: request.fromDay >= from && request.startsHalf,
        endsHalf: request.toDay <= to && request.endsHalf,
        workDays: owner.workDays,
        holidays: new Set(holidays.filter((holiday) => holiday.locationId === null || holiday.locationId === owner.homeLocationId).map((holiday) => holiday.day)),
      });
      const key = `${request.employeeId}|${request.leaveTypeId}`;
      const sum = taken.get(key) ?? { requests: 0, days: 0 };
      taken.set(key, { requests: sum.requests + 1, days: sum.days + days });
    }
    const rows: ReportRow[] = people.flatMap((person) =>
      [...taken.entries()]
        .filter(([key]) => key.startsWith(`${person.id}|`))
        .map(([key, sum]) => ({ type: typeOf.get(key.split("|")[1]!), sum }))
        .sort((a, b) => (a.type?.position ?? 0) - (b.type?.position ?? 0) || (a.type?.name ?? "").localeCompare(b.type?.name ?? ""))
        .map(({ type, sum }) => ({
          cells: { employee: person.name, employeeCode: person.code, branch: person.homeName, leaveType: type?.name ?? "", requests: sum.requests, leaveDaysTaken: half(sum.days) },
          href: fileOf(person.id),
        })),
    );
    const total = (key: "requests" | "leaveDaysTaken") => rows.reduce((sum, row) => sum + Number(row.cells[key] ?? 0), 0);
    return {
      ...resultFrame("hr-leave-taken", input, viewer, clock),
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "leaveType", kind: "text" },
        { key: "requests", kind: "number" },
        { key: "leaveDaysTaken", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { requests: total("requests"), leaveDaysTaken: half(total("leaveDaysTaken")) } : null,
      notes: [{ key: "reports.notes.hrLeaveTaken" }],
      totalRows: rows.length,
    };
  },
});
