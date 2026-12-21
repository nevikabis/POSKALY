import { BUSINESS_STATUSES, GYM_ACCESS_DAILY, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { accessOn } from "../gym-access";
import { closeStaleVisits } from "./gate";

/**
 * BT Wave 3 G3 (D-786): a gym's daily work, registered by `registerCoreJobs` (core/cron/jobs.ts).
 *
 *   gym-access.daily   hourly fan-out to every business that runs, run at the shop's 3 in the morning (`localHour`), inside
 *                      the business's scope (runTenant), only while the type's feature `gym.access` is the shop's: every visit
 *                      left open past its facility's closing time or the gate's auto-close hours is closed (`closeStaleVisits`,
 *                      at that closing time). Only rows still open are touched, so a second run closes nothing more.
 */
export async function runGymAccessDaily(now: Date = new Date()): Promise<{ visitsClosed: number }> {
  return { visitsClosed: await closeStaleVisits(now) };
}

export function registerGymAccessJobs(): void {
  registerJobHandler(GYM_ACCESS_DAILY, GYM_ACCESS_DAILY.schema, async ({ at }) => {
    if (!(await accessOn())) return;
    await runGymAccessDaily(new Date(at));
  });
  registerTenantFanOut({ key: "gym-access-daily", job: GYM_ACCESS_DAILY, cron: "35 * * * *", slotSeconds: 3600, localHour: 3, statuses: BUSINESS_STATUSES });
}

registerGymAccessJobs();
