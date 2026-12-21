import * as z from "zod";
import { registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { runInstallmentsDaily } from "./installment-daily";

/** BT port wave 4: posmic's job (packages/jobs/src/catalog-installments.ts); a job is its name and payload schema. */
export const INSTALLMENTS_DAILY = { name: "installments.daily", schema: z.object({ at: z.string(), timezone: z.string().optional() }) };

/**
 * CG3 W3-T1: the worker's side of installments, run from GET /api/cron/port-jobs.
 *
 *   installments.daily   each run works from the shop's late-fee hour on (late fees, statuses, `installment.due`,
 *                        reminders), every step claimed once a day.
 */
export function registerInstallmentJobs(): void {
  registerJobHandler(INSTALLMENTS_DAILY, INSTALLMENTS_DAILY.schema, async ({ at, timezone }) => runInstallmentsDaily(new Date(at), timezone));
  registerTenantFanOut({ key: "installments-daily", job: INSTALLMENTS_DAILY, cron: "20 * * * *" });
}

registerInstallmentJobs();
