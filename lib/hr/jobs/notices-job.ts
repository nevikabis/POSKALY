import "server-only";

import { and, eq, exists, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { addDays, businessDay, businessMinuteOfDay, resolveTimeZone } from "@/lib/dates/business-time";
import { remindApprovals } from "@/lib/hr/approvals";
import { notifyDocumentExpiring, notifyOfflinePunches } from "@/lib/hr/hr-notices";
import { hrOn } from "@/lib/hr/hr-switch";
import { announceProbationsEnding } from "@/lib/hr/probation";
import { announceTrainingsExpiring } from "@/lib/hr/trainings";
import { getDb, type Db } from "@/lib/pg/client";
import { employeeDocuments, employees, hrTimeEntries } from "@/lib/pg/schema";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The `hr-notices` job, every hour (app/api/cron/hr-notices, docs/HRM_PLAN.md
 * §4.11). Once the business's clock reaches Settings → Notifications "Daily
 * digests from", it sends the HR digests:
 *
 * - **Documents expiring** (P7): the documents of the people still employed
 *   that expire within Settings → HR "Notice before a document expires"
 *   (or have expired), each once: `expiry_warned_for` takes the expiry date
 *   the warning went out for, so a document given a new date warns again.
 * - **Offline clock-ins to confirm** (P11), per branch: the hr-attendance job
 *   sends the same digest in the branch's 09:00 hour; one dedupe key per
 *   branch and day keeps it to one a day, whichever runs first.
 *
 * Does nothing while HR is switched off (P37).
 */

export interface HrNoticesJobResult {
  /** Set when the job did nothing because HR is off. */
  skipped?: "hr_off";
  /** False before the day's digest hour: nothing was looked at. */
  ran?: boolean;
  /** Documents announced by this run. */
  documents?: number;
  /** Branches told of their offline clock-ins still to confirm. */
  offlineDigests?: number;
  /** HRM2: approval steps reminded or sent on to the next step's people (only when some were). */
  approvalReminders?: number;
  /** HRM2: probations announced as ending soon (only when some were). */
  probationNotices?: number;
  /** HRM2: training records announced as running out (only when some were). */
  trainingNotices?: number;
}

/** What each HRM2 notice function is handed by the job. */
export interface HrNoticesContext {
  now: Date;
  timeZone: string;
  hr: HrSettings;
  db: Db;
}

// HRM2 (docs/HRM2_PLAN.md §6.2): one function each, filled by the tab named beside it; the job only
// calls them. W0 left them empty. Each checks its own switch and returns how many it announced.

/** W1-A: approval steps waiting past Settings → HR's days, reminded once and then sent on (Q7). Every hour. */
export async function runApprovalReminders(context: HrNoticesContext): Promise<number> {
  return remindApprovals(context);
}

/** W1-F: probations ending within the notice days (§4.10), each once. In the day's digest. */
export async function runProbationNotices(context: HrNoticesContext): Promise<number> {
  return announceProbationsEnding(context);
}

/** W2-D: training records running out within the notice days (§4.14), each once. In the day's digest. */
export async function runTrainingExpiryNotices(context: HrNoticesContext): Promise<number> {
  return announceTrainingsExpiring(context);
}

/** A count added to the result only when there is one, so a quiet run reads as it always did. */
const counted = <K extends string>(key: K, count: number) => (count > 0 ? ({ [key]: count } as Record<K, number>) : {});

export async function runHrNoticesJob(now: Date = new Date()): Promise<HrNoticesJobResult> {
  const stored = await getSettingsLean();
  if (!(await hrOn(stored))) return { skipped: "hr_off" };
  const timeZone = resolveTimeZone(stored.general?.timezone);
  const hr = normalizeHrSettings(stored.hr);
  const db = getDb();
  const context: HrNoticesContext = { now, timeZone, hr, db };
  const reminders = counted("approvalReminders", await runApprovalReminders(context));
  const { digestHour } = normalizeNotificationSettings(stored.notifications);
  if (businessMinuteOfDay(now, timeZone) < digestHour * 60) return { ran: false, ...reminders };

  // P7: claimed first, so two runs at once never announce a document twice.
  const horizon = addDays(businessDay(now, timeZone), hr.documentExpiryNoticeDays);
  const claimed = await db
    .update(employeeDocuments)
    .set({ expiryWarnedFor: sql`${employeeDocuments.expiresOn}` })
    .where(
      and(
        isNull(employeeDocuments.deletedAt),
        isNotNull(employeeDocuments.expiresOn),
        lte(employeeDocuments.expiresOn, horizon),
        or(isNull(employeeDocuments.expiryWarnedFor), ne(employeeDocuments.expiryWarnedFor, employeeDocuments.expiresOn)),
        exists(
          db
            .select({ one: sql`1` })
            .from(employees)
            .where(and(eq(employees._id, employeeDocuments.employeeId), eq(employees.status, "active"))),
        ),
      ),
    )
    .returning({ _id: employeeDocuments._id });
  if (claimed.length > 0) await notifyDocumentExpiring({ documentIds: claimed.map((row) => row._id) });

  // P11: the offline clock-ins still to confirm, per branch.
  const waiting = await db
    .select({ locationId: hrTimeEntries.locationId, count: sql<number>`count(*)::int` })
    .from(hrTimeEntries)
    .where(eq(hrTimeEntries.unconfirmed, true))
    .groupBy(hrTimeEntries.locationId);
  let offlineDigests = 0;
  for (const row of waiting) {
    if (Number(row.count) <= 0) continue;
    await notifyOfflinePunches({ locationId: row.locationId, count: Number(row.count) });
    offlineDigests += 1;
  }

  return {
    ran: true,
    documents: claimed.length,
    offlineDigests,
    ...reminders,
    ...counted("probationNotices", await runProbationNotices(context)),
    ...counted("trainingNotices", await runTrainingExpiryNotices(context)),
  };
}
