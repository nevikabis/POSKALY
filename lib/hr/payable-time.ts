import "server-only";

import { inArray } from "drizzle-orm";
import { attendanceFor, attendancePeople } from "@/lib/hr/attendance";
import { waivedDaysFor, waiverKey } from "@/lib/hr/attendance-waivers";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { payDaysOf, type PayTime } from "@/lib/hr/pay-calc";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employees } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * The hours a pay run pays (docs/HRM_PLAN.md §4.7 steps 2–5): the one seam
 * between the pay run and the attendance rules.
 *
 * The count is W2-A's (lib/hr/attendance.ts `attendanceFor`, `count:
 * "payable"`), so the timesheet and the pay run show the same minutes:
 * entries closed, confirmed (P11) and approved (P16), with rounding, paid
 * and automatic breaks (P13), daily and weekly overtime (P15) and absences
 * against the roster or, in a week without one, the working days (P14).
 * tests/hr-pay-attendance.test.ts proves §4.7's examples on it.
 *
 * HRM2 (docs/HRM2_PLAN.md §4.4, Q13): while the late rule is on, the days a
 * manager forgave (lib/hr/attendance-waivers.ts) are left out here, for pay
 * only: a forgiven absence is not an absence to deduct, and each day's late
 * and early minutes (`lateness`) leave out the forgiven ones.
 */

export interface PayableTimeInput {
  employeeIds: readonly string[];
  from: string;
  to: string;
  settings: HrSettings;
  now?: Date;
}

export interface PayableTime extends PayTime {
  /** The entries counted: an approved run locks them (`hr_time_entries.pay_run_id`, P16). */
  entryIds: string[];
}

const emptyTime = (): PayableTime => ({ days: [], absentDays: [], missingOut: 0, unconfirmed: 0, unapproved: 0, entryIds: [] });

/** Each person's payable minutes by day in `from`–`to`, their absences, and what kept other entries out. */
export async function payableMinutesFor(input: PayableTimeInput, executor: Executor = getDb()): Promise<Map<string, PayableTime>> {
  const ids = [...new Set(input.employeeIds.filter(isValidId))];
  const result = new Map(ids.map((id) => [id, emptyTime()]));
  if (ids.length === 0) return result;
  const people = await attendancePeople(inArray(employees._id, ids), executor, ids.length);
  const lateRuleOn = hrFeatureOn(input.settings, "lateRule");
  const [attendance, waived] = await Promise.all([
    attendanceFor({ people, from: input.from, to: input.to, now: input.now, settings: input.settings, count: "payable", executor }),
    lateRuleOn ? waivedDaysFor(executor, ids, input.from, input.to) : Promise.resolve(new Set<string>()),
  ]);
  for (const [employeeId, { summary, entries }] of attendance) {
    const closed = entries.filter((entry) => entry.status === "closed" && entry.clockOutAt);
    const time: PayableTime = {
      days: payDaysOf(summary.days, summary.weeks),
      absentDays: summary.days.filter((day) => day.status === "absent" && !waived.has(waiverKey(employeeId, day.day, "absent"))).map((day) => day.day),
      missingOut: entries.length - closed.length,
      unconfirmed: closed.filter((entry) => entry.unconfirmed).length,
      unapproved: closed.filter((entry) => !entry.unconfirmed && !entry.approvedAt).length,
      entryIds: closed.filter((entry) => !entry.unconfirmed && entry.approvedAt).map((entry) => entry.id),
    };
    if (lateRuleOn) {
      time.lateness = summary.days
        .map((day) => ({
          day: day.day,
          lateMinutes: waived.has(waiverKey(employeeId, day.day, "late")) ? 0 : day.lateMinutes,
          earlyMinutes: waived.has(waiverKey(employeeId, day.day, "early")) ? 0 : day.earlyMinutes,
        }))
        .filter((day) => day.lateMinutes > 0 || day.earlyMinutes > 0);
    }
    result.set(employeeId, time);
  }
  return result;
}
