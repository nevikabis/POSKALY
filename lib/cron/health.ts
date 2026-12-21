import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { isCronRequestAuthorized } from "@/lib/cron/cron-auth";
import { db } from "@/lib/pg/client";
import { cronRuns } from "@/lib/pg/schema/identity";

/**
 * Whether the background jobs are actually running.
 *
 * The problem this solves is not a job that throws — that logs, and somebody
 * eventually reads the log. It is a job that is never *invoked*: a host whose
 * scheduler was never set up, so the email outbox never drains and nothing
 * anywhere says so.
 *
 * Which is why the check is deliberately **not** itself a scheduled job. It
 * would fail in exactly the same silence. It runs when someone opens the
 * dashboard, which is the one moment a human is present to be told.
 */

/**
 * How long each job may go quiet before it is treated as not running.
 *
 * Generously above its schedule — several times the interval — because the
 * point is to catch "never fires", not to grumble about a late minute. A job
 * whose cadence changes in the deploy's schedule needs its entry changed here
 * too, or the alert becomes noise and gets ignored. A session adding a cron
 * route adds its job here (and wraps the route in `withCronRun`).
 */
export const CRON_STALE_AFTER_MS: Record<string, number> = {
  "email-deliveries": 30 * 60 * 1000, // every 5 minutes
  "store-credit": 2 * 60 * 60 * 1000, // every 15 minutes
  "recurring-expenses": 6 * 60 * 60 * 1000, // every hour
  // N1
  "notification-digests": 6 * 60 * 60 * 1000, // every hour
  "register-watch": 6 * 60 * 60 * 1000, // every hour
  housekeeping: 36 * 60 * 60 * 1000, // daily
  "accounting-reconcile": 36 * 60 * 60 * 1000, // daily
  "accounting-recoveries": 2 * 60 * 60 * 1000, // every 15 minutes
  // Gift card audit R7
  "gift-card-expiry": 36 * 60 * 60 * 1000, // daily
  // Roles review 14
  "staff-access": 6 * 60 * 60 * 1000, // every hour
  // HRM
  "hr-attendance": 6 * 60 * 60 * 1000, // every hour
  "hr-leave": 36 * 60 * 60 * 1000, // daily
  "hr-notices": 6 * 60 * 60 * 1000, // every hour
  "hr-housekeeping": 36 * 60 * 60 * 1000, // daily
  // CRM §4.6: campaigns
  "marketing-send": 30 * 60 * 1000, // every minute
  "report-schedules": 6 * 60 * 60 * 1000, // hourly
  "port-jobs": 30 * 60 * 1000, // every 5 minutes
};

/**
 * The jobs of a part the business switched off (config/cron.config.ts `feature`): HR's while
 * Settings → HR is off. They are not reported, so a business that never scheduled them, because
 * it does not use HR, hears nothing new (docs/HRM_PLAN.md P37). Never throws: unknown is "none".
 */
export async function switchedOffCronJobs(): Promise<Set<string>> {
  try {
    const { CRON_JOBS } = await import("@/config/cron.config");
    if (!CRON_JOBS.some((job) => job.feature === "hr")) return new Set();
    const [{ getSettingsLean }, { hrSwitchedOn }] = await Promise.all([
      import("@/lib/settings/settings-store"),
      import("@/lib/settings/sections/hr"),
    ]);
    if (hrSwitchedOn((await getSettingsLean()).hr)) return new Set();
    return new Set(CRON_JOBS.filter((job) => job.feature === "hr").map((job) => job.job));
  } catch {
    return new Set();
  }
}

/**
 * Record that a job ran. Called by the job, at the end of its own work.
 *
 * Never throws: a bookkeeping write must not turn a successful run into a
 * failed one, and must not stop the next job in a sequence.
 */
async function recordCronRun(
  job: string,
  outcome: { ok: boolean; error?: unknown } = { ok: true },
): Promise<void> {
  try {
    const error =
      outcome.error instanceof Error
        ? outcome.error.message
        : outcome.error
          ? String(outcome.error)
          : undefined;

    const now = new Date();
    const row = outcome.ok
      ? { lastRunAt: now, lastStatus: "ok" as const, consecutiveFailures: 0, lastError: null }
      : // `lastRunAt` still moves on a failure: the job *was* invoked, which
        // is the thing this record exists to prove. A run that fails every
        // time is a different problem, and `consecutiveFailures` names it.
        { lastRunAt: now, lastStatus: "failed" as const, lastError: error?.slice(0, 500) ?? null };
    await db
      .insert(cronRuns)
      .values({ job, ...row, consecutiveFailures: outcome.ok ? 0 : 1 })
      .onConflictDoUpdate({
        target: cronRuns.job,
        set: {
          ...row,
          ...(outcome.ok ? {} : { consecutiveFailures: sql`${cronRuns.consecutiveFailures} + 1` }),
          updatedAt: now,
        },
      });
  } catch (writeError) {
    console.error(`Failed to record the ${job} cron run:`, writeError);
  }
}

export interface CronHealthEntry {
  job: string;
  lastRunAt: Date | null;
  /** True when the job has never run, or not within its allowance. */
  stale: boolean;
  /** True when it is running but failing every time. */
  failing: boolean;
  lastError?: string;
}

/**
 * One line per configured job, and whether it is keeping its schedule.
 *
 * A job that has never run at all is reported as stale rather than skipped —
 * on a plan that cannot schedule it, "never" is precisely the symptom.
 */
export async function getCronHealth(
  now: number = Date.now(),
): Promise<CronHealthEntry[]> {
  const rows = await db
    .select({
      job: cronRuns.job,
      lastRunAt: cronRuns.lastRunAt,
      lastStatus: cronRuns.lastStatus,
      lastError: cronRuns.lastError,
      consecutiveFailures: cronRuns.consecutiveFailures,
    })
    .from(cronRuns);
  const byJob = new Map(rows.map((row) => [row.job, row]));

  return Object.entries(CRON_STALE_AFTER_MS).map(([job, allowance]) => {
    const row = byJob.get(job);
    const lastRunAt = row?.lastRunAt ? new Date(row.lastRunAt) : null;

    return {
      job,
      lastRunAt,
      stale: !lastRunAt || now - lastRunAt.getTime() > allowance,
      // Three strikes rather than one: a single failure is usually a provider
      // hiccup the next run clears on its own.
      failing: (row?.consecutiveFailures ?? 0) >= 3,
      lastError: row?.lastError ?? undefined,
    };
  });
}

/** N1: one row per scheduled job for the health screens, with its schedule (config/cron.config.ts). */
export interface CronJobHealth extends Omit<CronHealthEntry, "lastRunAt"> {
  path: string;
  schedule: string;
  description: string;
  lastRunAt: string | null;
  consecutiveFailures: number;
}

export async function getCronJobsHealth(now: number = Date.now()): Promise<CronJobHealth[]> {
  const { CRON_JOBS } = await import("@/config/cron.config");
  const [health, rows, off] = await Promise.all([
    getCronHealth(now),
    db.select({ job: cronRuns.job, consecutiveFailures: cronRuns.consecutiveFailures }).from(cronRuns),
    switchedOffCronJobs(),
  ]);
  const byJob = new Map(health.map((entry) => [entry.job, entry]));
  const failures = new Map(rows.map((row) => [row.job, row.consecutiveFailures ?? 0]));
  return CRON_JOBS.filter((job) => !off.has(job.job)).map((job) => {
    const entry = byJob.get(job.job);
    return {
      job: job.job,
      path: job.path,
      schedule: job.schedule,
      description: job.description,
      lastRunAt: entry?.lastRunAt ? entry.lastRunAt.toISOString() : null,
      stale: entry?.stale ?? true,
      failing: entry?.failing ?? false,
      ...(entry?.lastError ? { lastError: entry.lastError } : {}),
      consecutiveFailures: failures.get(job.job) ?? 0,
    };
  });
}

/**
 * Wrap a cron route so every invocation is recorded.
 *
 * A wrapper rather than a line inside each handler: the whole value of this
 * record is that it is never missed. A handler that returns early — demo mode
 * skipping a real send, say — still counts as a run, because the schedule did
 * fire and that is the thing being proved. An unauthorized call does not: it
 * is somebody's curl, not the scheduler.
 */
export function withCronRun(
  job: string,
  handler: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    if (!isCronRequestAuthorized(request)) {
      return NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 },
      );
    }
    try {
      const response = await handler(request);
      if (response.status === 200) await recordCronRun(job, { ok: true });
      return response;
    } catch (error) {
      // Recorded, then rethrown: the failure still belongs in the platform's
      // own logs, and the caller still gets its 500.
      await recordCronRun(job, { ok: false, error });
      throw error;
    }
  };
}

/**
 * Tell the people who run the business when a background job has stopped
 * or fails every time. Called from the dashboard after the response is sent
 * (`after()`), so the page itself never waits on it, and the one place that
 * is certainly visited is the one that raises the alarm.
 *
 * Deduped by the set of broken jobs: a business that stays broken is told
 * once, and told again only when a different job joins them. The alert goes
 * to whoever holds Settings → Maintenance, where the schedule is explained.
 */
export async function reportStaleCronJobs(): Promise<void> {
  try {
    const [all, off] = await Promise.all([getCronHealth(), switchedOffCronJobs()]);
    const health = all.filter((entry) => !off.has(entry.job));
    const stale = health.filter((entry) => entry.stale).map((entry) => entry.job);
    const failing = health.filter((entry) => entry.failing).map((entry) => entry.job);
    if (stale.length === 0 && failing.length === 0) return;

    const { notifyStaleJobs } = await import("@/lib/notifications/instant-events");
    await notifyStaleJobs({ stale, failing });
  } catch (error) {
    console.error("Failed to check background job health:", error);
  }
}
