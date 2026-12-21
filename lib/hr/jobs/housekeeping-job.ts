import "server-only";

import { hrOn } from "@/lib/hr/hr-switch";
import { eraseDueEmployees } from "@/lib/hr/privacy";
import { eraseDueCandidates } from "@/lib/hr/recruitment";

/**
 * The `hr-housekeeping` job, daily (app/api/cron/hr-housekeeping, docs/HRM_PLAN.md).
 * Erases the private data of people whose employment ended longer ago than
 * Settings → HR "Erase private data after" (P34): their documents from
 * storage too; the name, number, hours and pay history stay
 * (lib/hr/privacy.ts). Each erasure is in the activity log, without a value.
 *
 * HRM2 (docs/HRM2_PLAN.md Q23): it also erases the details of candidates
 * rejected longer ago than Settings → HR → Recruitment "Erase rejected
 * candidates after" months, all but the name (lib/hr/recruitment.ts).
 *
 * Does nothing while HR is switched off (P37) or the setting is off.
 */

export interface HrHousekeepingJobResult {
  /** Set when the job did nothing because HR is off. */
  skipped?: "hr_off";
  /** The files whose private data it erased. */
  erased?: number;
  /** The rejected candidates whose details it erased (Q23); left out when none. */
  candidatesErased?: number;
}

export async function runHrHousekeepingJob(now: Date = new Date()): Promise<HrHousekeepingJobResult> {
  if (!(await hrOn())) return { skipped: "hr_off" };
  const { erased } = await eraseDueEmployees(now);
  const { erased: candidatesErased } = await eraseDueCandidates(now);
  return candidatesErased > 0 ? { erased, candidatesErased } : { erased };
}
