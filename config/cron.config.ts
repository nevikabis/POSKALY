/**
 * The background jobs a deployment schedules, in one place: the crontab in
 * `deploy/` and the README are written from this list, and
 * `tests/cron-health.test.ts` checks that every job here has a route, is
 * wrapped in `withCronRun`, and has a stale allowance in
 * `lib/cron/health.ts` — so a job added to the schedule is never left
 * unmonitored.
 *
 * Each job is a GET on its path, authenticated with `CRON_SECRET`
 * (`lib/cron/cron-auth.ts`). A session adding a job appends it here.
 */
export interface CronJob {
  /** The job's name: its folder under `app/api/cron/` and its `CronRun` row. */
  job: string;
  path: string;
  /** Five-field cron expression. */
  schedule: string;
  description: string;
  /**
   * A part of the app the business can switch off (lib/navigation/nav.ts `NavFeature`): while it
   * is off, the job is left out of the health screens and the "jobs have stopped" alert, so a
   * business that never scheduled it is not told it stopped (docs/HRM_PLAN.md P37).
   */
  feature?: "hr";
}

export const CRON_JOBS: readonly CronJob[] = [
  {
    job: "email-deliveries",
    path: "/api/cron/email-deliveries",
    schedule: "*/5 * * * *",
    description: "Retries queued email and SMS.",
  },
  // M3: store credit lots past their expiry, and till holds no sale settled.
  {
    job: "store-credit",
    path: "/api/cron/store-credit",
    schedule: "*/15 * * * *",
    description: "Expires store credit past its date and gives back abandoned POS holds.",
  },
  // G2: the copies repeating expenses owe (rent, salaries), each dated the day it fell due.
  {
    job: "recurring-expenses",
    path: "/api/cron/recurring-expenses",
    schedule: "10 * * * *",
    description: "Records the copies repeating expenses owe, each on the day it fell due.",
  },
  // N1: the notification checks, the clean-up, and the nightly books check G1 asked for.
  {
    job: "notification-digests",
    path: "/api/cron/notification-digests",
    schedule: "5 * * * *",
    description: "Sends the day's digests (low stock, late orders, bills due, customers' dues, expiring store credit) once the business's clock reaches Settings → Notifications \"Daily digests from\".",
  },
  {
    job: "register-watch",
    path: "/api/cron/register-watch",
    schedule: "20 * * * *",
    description: "Reports registers still open past Settings → Notifications \"Registers closed by\".",
  },
  {
    job: "housekeeping",
    path: "/api/cron/housekeeping",
    schedule: "40 3 * * *",
    description: "Deletes delivery logs past their retention, spent idempotency keys, expired rate-limit counters and old notifications. Never a business document.",
  },
  {
    job: "accounting-reconcile",
    path: "/api/cron/accounting-reconcile",
    schedule: "15 2 * * *",
    description: "Posts any journal a document is missing, rebuilds the balance caches, and tells the accountants when the books need a look.",
  },
  // G1: a posting that failed is tried again when it is due, not only at night.
  {
    job: "accounting-recoveries",
    path: "/api/cron/accounting-recoveries",
    schedule: "*/15 * * * *",
    description: "Posts the journals that failed to post as soon as each is due to be tried again (Books check → Postings waiting).",
  },
  // Gift card audit R7: the expiry reminder, and breakage when the business books it.
  {
    job: "gift-card-expiry",
    path: "/api/cron/gift-card-expiry",
    schedule: "0 4 * * *",
    description: "Reminds holders of gift cards that expire soon, and, when Settings → Gift cards books breakage, takes what expired cards still hold into income.",
  },
  // Roles review 14: temporary staff access.
  {
    job: "staff-access",
    path: "/api/cron/staff-access",
    schedule: "25 * * * *",
    description: "Warns the people who manage a staff member a few days before their access end date, and logs the end and signs them out once it passes.",
  },
  // HRM (docs/HRM_PLAN.md): each does nothing while Settings → HR is off.
  {
    job: "hr-attendance",
    path: "/api/cron/hr-attendance",
    schedule: "30 * * * *",
    description: "Marks time entries nobody clocked out of as \"clock out missing\" and tells the managers; once a day, the offline entries still to confirm.",
    feature: "hr",
  },
  {
    job: "hr-leave",
    path: "/api/cron/hr-leave",
    schedule: "50 2 * * *",
    description: "Gives the year's and month's leave ahead of time, and carries leave over or expires it at the end of a leave year.",
    feature: "hr",
  },
  {
    job: "hr-notices",
    path: "/api/cron/hr-notices",
    schedule: "35 * * * *",
    description: "Sends the HR digests, such as employee documents about to expire, once the business's clock reaches Settings → Notifications \"Daily digests from\".",
    feature: "hr",
  },
  {
    job: "hr-housekeeping",
    path: "/api/cron/hr-housekeeping",
    schedule: "55 3 * * *",
    description: "Erases the private details of people who left longer ago than Settings → HR says, when it says to.",
    feature: "hr",
  },
  // CRM §4.6: campaigns. Every minute, so "Send now" and a scheduled time are kept; a run with nothing to send is a few reads.
  {
    job: "marketing-send",
    path: "/api/cron/marketing-send",
    schedule: "* * * * *",
    description: "Starts the campaigns whose time has come and sends the next batch of each (100 a channel), outside the quiet hours and within the daily SMS limit of Settings → Marketing. Sends nothing on a demo.",
  },
  { job: "report-schedules", path: "/api/cron/report-schedules", schedule: "0 * * * *", description: "Emails due scheduled reports as each recipient, with their own report permission and branch scope." },
  // BT port (docs/CLOUD_PORT.md): posmic's scheduled jobs, every one each call (lib/port-shims/jobs.ts); each is safe to run twice.
  {
    job: "port-jobs",
    path: "/api/cron/port-jobs",
    schedule: "*/5 * * * *",
    description: "Runs the business type's scheduled work: appointment reminders and expiries, restaurant orders for later, service job and installment checks, digital deliveries, memberships, gym visits left open, asset maintenance, and the hotel's night audit and housekeeping. A job for a module the shop does not use finds nothing to do.",
  },
];
