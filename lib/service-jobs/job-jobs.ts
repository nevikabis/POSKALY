import * as z from "zod";
import { registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { expireQuotes } from "./job-quotes";
import { flagBreachedJobs, markMissedVisits } from "./job-report";

/** BT port wave 4: posmic's job (packages/jobs/src/catalog-service-jobs.ts); a job is its name and payload schema. */
export const SERVICE_JOBS_DAILY = { name: "service-jobs.daily", schema: z.object({ at: z.string(), timezone: z.string().optional() }) };

/**
 * CG3 W3-T5: the worker's side of the job cards, run from GET /api/cron/port-jobs.
 *
 *   service-jobs.daily   the SLA chip follows the day (a job past its time is flagged), a visit nobody checked into is
 *                        marked Missed, and a quote that ran out expires. Each step claims its rows once, so the later
 *                        runs of a day find nothing new.
 */
export function registerServiceJobJobs(): void {
  registerJobHandler(SERVICE_JOBS_DAILY, SERVICE_JOBS_DAILY.schema, async ({ at }) => {
    const now = new Date(at);
    await flagBreachedJobs(now);
    await markMissedVisits(now);
    await expireQuotes(now);
  });
  registerTenantFanOut({ key: "service-jobs-daily", job: SERVICE_JOBS_DAILY, cron: "50 * * * *" });
}

registerServiceJobJobs();
