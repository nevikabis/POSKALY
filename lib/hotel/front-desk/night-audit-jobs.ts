import { BUSINESS_STATUSES, HOTEL_NIGHT_AUDIT, localClock, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { businessDay } from "../../dates/business-time";
import { hotelOn } from "../hotel-access";
import { hotelOpsSettings } from "../housekeeping/ops-access";
import { catchUpNightAudits, resumeStuckRuns, retryFailedRuns } from "./night-audit";
import { latestClosableNight } from "./night-audit-catch-up";

/**
 * BT Wave 3 Lane H6 (D-790): the scheduled night audit, registered by `registerCoreJobs` (core/cron/jobs.ts).
 *
 *   hotel.night-audit   hourly fan-out to every business that runs; inside the business's scope (runTenant), only while the
 *                       type's feature `hotel.pms` is the shop's.
 *
 * HC lane D (D-813, HC-13, Q7): every hour, not only at the audit hour, the job
 * - audits every night after the last audited one up to the latest night whose audit hour has passed, in order (a server
 *   down at 02:00 catches the missed nights up at its next start; `catchUpNightAudits`, trigger `job`, once per night);
 * - tries again the failures of runs `done_with_failures` (each run up to three times; the desk may always retry);
 * - runs again a run left `running` for an hour (a crash), into the same record.
 * Up to date and with nothing failed, an hour's run reads two rows and does nothing.
 */
export async function runScheduledNightAudit(at: Date, timezone: string): Promise<{ ran: boolean; night: string | null; nights: string[]; retried: number }> {
  const settings = await hotelOpsSettings();
  const clock = localClock(at, timezone);
  const upTo = latestClosableNight(clock, settings.auditHour);
  const runs = await catchUpNightAudits({ upTo, trigger: "job", actorId: null, today: businessDay(at, timezone) });
  const retried = await retryFailedRuns();
  await resumeStuckRuns(at);
  return { ran: runs.length > 0, night: runs.at(-1)?.auditNight ?? null, nights: runs.map((run) => run.auditNight), retried: retried.length };
}

export function registerNightAuditJobs(): void {
  registerJobHandler(HOTEL_NIGHT_AUDIT, HOTEL_NIGHT_AUDIT.schema, async ({ at, timezone }) => {
    if (!(await hotelOn())) return;
    await runScheduledNightAudit(new Date(at), timezone);
  });
  registerTenantFanOut({ key: "hotel-night-audit", job: HOTEL_NIGHT_AUDIT, cron: "5 * * * *", slotSeconds: 3600, statuses: BUSINESS_STATUSES });
}

registerNightAuditJobs();
