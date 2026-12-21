import "server-only";

import { hrOn } from "@/lib/hr/hr-switch";
import { activeEmployeeIds, ensureLeaveGrants } from "@/lib/hr/leave-ledger";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The `hr-leave` job, daily (app/api/cron/hr-leave, docs/HRM_PLAN.md).
 * Writes the leave grants and monthly accruals ahead of time (a balance read
 * writes them anyway, `ensureLeaveGrants`, so nothing is wrong without this
 * job), and at a leave year's end carries days over and expires the rest (P20).
 *
 * Works through everyone employed in small groups, each in its own
 * transaction, so one busy person never holds up the rest. Does nothing
 * while HR is switched off (P37).
 */

export interface HrLeaveJobResult {
  /** Set when the job did nothing because HR is off. */
  skipped?: "hr_off";
  /** People looked at. */
  employees?: number;
  /** Ledger lines written: grants, accruals, carry-overs and expiries. */
  entries?: number;
}

/** People per transaction. */
const BATCH = 50;

export async function runHrLeaveJob(now: Date = new Date()): Promise<HrLeaveJobResult> {
  const settings = await getSettingsLean();
  if (!(await hrOn(settings))) return { skipped: "hr_off" };
  const ids = await activeEmployeeIds();
  let entries = 0;
  for (let index = 0; index < ids.length; index += BATCH) {
    entries += await ensureLeaveGrants(ids.slice(index, index + BATCH), { now, settings });
  }
  return { employees: ids.length, entries };
}
