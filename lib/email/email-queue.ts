import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { CRON_STALE_AFTER_MS } from "@/lib/cron/health";
import { db } from "@/lib/pg/client";
import { cronRuns, emailDeliveries } from "@/lib/pg/schema/identity";
import type { EmailDeliveryStatus } from "@/lib/email/email-delivery-status";
import { syncCustomerMessages } from "@/lib/marketing/customer-messages";

/**
 * Emails stuck in the outbox, for the warning on Settings → Email.
 *
 * An email that fails its first try is retried by one background job,
 * `/api/cron/email-deliveries`, every 5 minutes. Where that job is never
 * scheduled — no CRON_SECRET, a server with no scheduler, a Vercel plan that
 * drops the schedule — the email waits forever, and the day the job starts it
 * sends the whole backlog: order confirmations weeks after the order. Nothing
 * on the page said so; the log only counted them as "pending".
 *
 * Stuck means waiting with its next try overdue by more than `STUCK_AFTER_MS`:
 * three runs of the job should have reached it by then.
 */
export const STUCK_AFTER_MS = 15 * 60 * 1000;

const JOB = "email-deliveries";

const WAITING: EmailDeliveryStatus[] = ["queued", "retrying"];
const SENDING: EmailDeliveryStatus = "sending";
const CANCELLED: EmailDeliveryStatus = "cancelled";

function stuckFilter(now: number) {
  const overdue = new Date(now - STUCK_AFTER_MS);
  return or(
    and(
      inArray(emailDeliveries.status, WAITING),
      or(
        lte(emailDeliveries.nextAttemptAt, overdue),
        and(isNull(emailDeliveries.nextAttemptAt), lte(emailDeliveries.createdAt, overdue)),
      ),
    ),
    // A send that died part-way: only the job picks these up again.
    and(eq(emailDeliveries.status, SENDING), lte(emailDeliveries.lastAttemptAt, overdue)),
  );
}

export interface EmailQueueHealth {
  /** Waiting emails nothing has retried in time. */
  stuck: number;
  /** When the oldest of them was first queued (ISO), or null. */
  oldestStuckAt: string | null;
  job: {
    /** The retry job's last run (ISO), or null when it never ran here. */
    lastRunAt: string | null;
    /** It ran within its allowance (30 minutes for a 5-minute job). */
    running: boolean;
  };
  /**
   * The newest email tried in the last week, and whether that try worked. A
   * test that passed in September says nothing about a password revoked
   * since; with sign-up verification on, new accounts would wait for links
   * that never come.
   */
  lastAttempt: { ok: boolean; at: string; error?: string } | null;
}

export async function getEmailQueueHealth(
  now: number = Date.now(),
): Promise<EmailQueueHealth> {
  const filter = stuckFilter(now);
  const [stuck, [oldest], [run], [latest]] = await Promise.all([
    db.$count(emailDeliveries, filter),
    db
      .select({ createdAt: emailDeliveries.createdAt })
      .from(emailDeliveries)
      .where(filter)
      .orderBy(asc(emailDeliveries.createdAt), asc(emailDeliveries._id))
      .limit(1),
    db.select({ lastRunAt: cronRuns.lastRunAt }).from(cronRuns).where(eq(cronRuns.job, JOB)).limit(1),
    // By creation, which is indexed: a new email is tried as it is created.
    db
      .select({
        status: emailDeliveries.status,
        lastAttemptAt: emailDeliveries.lastAttemptAt,
        lastError: emailDeliveries.lastError,
      })
      .from(emailDeliveries)
      .where(
        and(
          gte(emailDeliveries.createdAt, new Date(now - 7 * 24 * 60 * 60 * 1000)),
          isNotNull(emailDeliveries.lastAttemptAt),
          inArray(emailDeliveries.status, ["sent", "failed", "retrying"]),
        ),
      )
      .orderBy(desc(emailDeliveries.createdAt), desc(emailDeliveries._id))
      .limit(1),
  ]);
  const lastRunAt = run?.lastRunAt ? new Date(run.lastRunAt) : null;
  return {
    stuck,
    oldestStuckAt: oldest?.createdAt ? new Date(oldest.createdAt).toISOString() : null,
    job: {
      lastRunAt: lastRunAt ? lastRunAt.toISOString() : null,
      running:
        lastRunAt !== null && now - lastRunAt.getTime() <= CRON_STALE_AFTER_MS[JOB],
    },
    lastAttempt:
      latest?.lastAttemptAt
        ? {
            ok: latest.status === "sent",
            at: new Date(latest.lastAttemptAt).toISOString(),
            ...(latest.status !== "sent" && latest.lastError
              ? { error: latest.lastError }
              : {}),
          }
        : null,
  };
}

/**
 * Stop the stuck emails from ever going out. They stay in the log as
 * cancelled, with the reason they failed, until the log's 90-day expiry; their
 * bodies and attachments (invoice PDFs) are dropped, as a sent email's are.
 *
 * Only what is stuck: an email queued a minute ago is still being sent.
 */
export async function cancelStuckEmailDeliveries(
  now: number = Date.now(),
): Promise<number> {
  const cancelled = await db
    .update(emailDeliveries)
    .set({ status: CANCELLED, html: null, text: null, attachments: null, nextAttemptAt: null })
    .where(stuckFilter(now))
    .returning({ customerMessageId: emailDeliveries.customerMessageId });
  // A customer's history says so too (docs/CRM_PLAN.md P19).
  await syncCustomerMessages(cancelled, CANCELLED);
  return cancelled.length;
}
