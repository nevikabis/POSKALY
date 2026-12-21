import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { closeEndedEmployments } from "@/lib/hr/employment";
import { notifyMissingClockOut, notifyOfflinePunches } from "@/lib/hr/hr-notices";
import { hrOn } from "@/lib/hr/hr-switch";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZones } from "@/lib/hr/hr-time-server";
import { isStaleOpenEntry } from "@/lib/hr/time-clock-rules";
import { getDb } from "@/lib/pg/client";
import { hrTimeEntries } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The `hr-attendance` job, every hour (app/api/cron/hr-attendance, docs/HRM_PLAN.md
 * §4.3). Turns open time entries past Settings → HR "clock out missing after"
 * (or open from an earlier day, on their branch's clock) into `missing_out`
 * and tells the branch's `hr.manage_attendance` once (`notifyMissingClockOut`,
 * P12); and once a day, in the branch's 09:00 hour, how many offline entries
 * are still to confirm there (`notifyOfflinePunches`, P11). It also turns
 * "Left" whoever's last working day has passed (W3-A, P33).
 *
 * The time clock does the first itself whenever someone clocks in again, so a
 * server without this cron still never pays a forgotten clock out; the job
 * only makes the managers hear sooner. Does nothing while HR is switched off
 * (P37).
 */

/** The hour of the day (on the branch's clock) the offline digest goes out. */
export const OFFLINE_DIGEST_HOUR = 9;

export interface HrAttendanceJobResult {
  /** Set when the job did nothing because HR is off. */
  skipped?: "hr_off";
  /** Open entries turned `missing_out` by this run. */
  missing?: number;
  /** Branches told of their offline entries still to confirm. */
  offlineDigests?: number;
  /** Employees whose last day passed, turned "Left" by this run (P33). */
  left?: number;
}

function hourOn(instant: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit" }).formatToParts(instant).find((part) => part.type === "hour");
  return Number(hour?.value ?? -1);
}

export async function runHrAttendanceJob(now: Date = new Date()): Promise<HrAttendanceJobResult> {
  const stored = await getSettingsLean();
  if (!(await hrOn(stored))) return { skipped: "hr_off" };
  const settings = normalizeHrSettings(stored.hr);
  const db = getDb();

  // P12: the open entries nobody clocked out of.
  const open = await db
    .select({ _id: hrTimeEntries._id, locationId: hrTimeEntries.locationId, day: hrTimeEntries.day, clockInAt: hrTimeEntries.clockInAt })
    .from(hrTimeEntries)
    .where(eq(hrTimeEntries.status, "open"));
  const zones = await branchTimeZones(open.map((entry) => entry.locationId), stored);
  const stale = open
    .filter((entry) => {
      const zone = zones.get(entry.locationId);
      return zone ? isStaleOpenEntry(entry, now, hrDay(now, zone), settings.missingClockOutHours) : false;
    })
    .map((entry) => entry._id);
  const turned = stale.length
    ? await db
        .update(hrTimeEntries)
        .set({ status: "missing_out", missingNotifiedAt: now, version: sql`${hrTimeEntries.version} + 1` })
        .where(and(inArray(hrTimeEntries._id, stale), eq(hrTimeEntries.status, "open")))
        .returning({ _id: hrTimeEntries._id })
    : [];
  // A "clock out missing" nobody has heard of yet (marked by a run that died before telling).
  const untold = await db
    .update(hrTimeEntries)
    .set({ missingNotifiedAt: now })
    .where(and(eq(hrTimeEntries.status, "missing_out"), isNull(hrTimeEntries.missingNotifiedAt)))
    .returning({ _id: hrTimeEntries._id });
  const told = [...turned, ...untold].map((row) => row._id);
  if (told.length > 0) await notifyMissingClockOut({ timeEntryIds: told });

  // P11: once a day per branch, the offline entries still to confirm.
  const waiting = await db
    .select({ locationId: hrTimeEntries.locationId, count: sql<number>`count(*)::int` })
    .from(hrTimeEntries)
    .where(eq(hrTimeEntries.unconfirmed, true))
    .groupBy(hrTimeEntries.locationId);
  const waitingZones = await branchTimeZones(waiting.map((row) => row.locationId), stored);
  let offlineDigests = 0;
  for (const row of waiting) {
    const zone = waitingZones.get(row.locationId);
    if (!zone || row.count <= 0 || hourOn(now, zone) !== OFFLINE_DIGEST_HOUR) continue;
    await notifyOfflinePunches({ locationId: row.locationId, count: Number(row.count) });
    offlineDigests += 1;
  }

  // P33: whoever's last working day has passed has left.
  const left = await closeEndedEmployments(now);

  return { missing: turned.length, offlineDigests, left };
}
