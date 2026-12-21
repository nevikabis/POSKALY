import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Clock } from "@/components/icons/i/clock";
import Link from "@/components/language/link";
import { Skeleton } from "@/components/ui/skeleton";
import { getCronJobsHealth } from "@/lib/cron/health";
import { notificationTranslator } from "@/lib/notifications/notification-text";

/**
 * The dashboard's word on the background jobs (N1), for whoever holds
 * Settings → Maintenance: one quiet line while every job keeps its schedule,
 * the stopped or failing ones by name when not, with the way to fix it.
 *
 * Reading it is the health check, and it never runs as a job itself: a
 * scheduler that is not set up would silence a scheduled checker the same
 * way (lib/cron/health.ts). The alarm in the bell is raised from the same
 * page view (`reportStaleCronJobs`, after the response).
 */
export async function CronHealthCard({ locale }: { locale: string }) {
  const t = notificationTranslator(locale);
  const jobs = await getCronJobsHealth();
  const broken = jobs.filter((job) => job.stale || job.failing);
  const never = broken.length === jobs.length && jobs.every((job) => !job.lastRunAt);

  if (broken.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-sm border bg-card px-4 py-3 text-sm text-muted-foreground" data-testid="cron-health-ok">
        <CircleCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <span>{t("cronHealth.allRunning", "All {count} background jobs are running on schedule.", { count: jobs.length })}</span>
        <Link href="/settings/maintenance" className="ms-auto shrink-0 text-xs font-medium underline-offset-4 hover:underline">
          {t("cronHealth.details", "Details")}
        </Link>
      </div>
    );
  }

  return (
    <section className="rounded-sm border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-900 dark:bg-amber-950/40" data-testid="cron-health-alert" aria-labelledby="cron-health-title">
      <div className="flex items-start gap-3">
        <CircleAlert className="mt-0.5 size-5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <h2 id="cron-health-title" className="font-semibold text-foreground">
            {never ? t("cronHealth.neverTitle", "Background jobs are not scheduled yet") : t("cronHealth.title", "Background jobs need attention")}
          </h2>
          <p className="text-muted-foreground">
            {t(
              "cronHealth.explain",
              "Queued email and text messages, reminders, digests and the nightly books check run from a scheduler that calls this app's job URLs. Until it does, they do not happen.",
            )}
          </p>
          <ul className="space-y-1">
            {broken.map((job) => (
              <li key={job.job} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {/* Gym & Club fixes (D18): what the job does, in plain words, never its raw name. */}
                <span className="font-medium text-foreground">{t(`cronHealth.jobs.${job.job}`, job.description)}</span>
                <span className="text-muted-foreground">
                  {job.failing
                    ? t("cronHealth.failing", "fails every time ({count} in a row)", { count: job.consecutiveFailures })
                    : job.lastRunAt
                      ? t("cronHealth.lastRan", "last ran {when}", {
                          when: new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(job.lastRunAt)),
                        })
                      : t("cronHealth.neverRan", "has never run")}
                </span>
              </li>
            ))}
          </ul>
          <Link
            href="/settings/maintenance"
            className="inline-flex items-center gap-1.5 rounded-[10px] border border-border bg-card px-3 py-1.5 text-xs font-semibold shadow-xs hover:bg-muted/60"
          >
            <Clock className="size-3.5" aria-hidden />
            {t("cronHealth.howTo", "See the schedule and how to set it up")}
          </Link>
        </div>
      </div>
    </section>
  );
}

export function CronHealthCardLoading() {
  return <Skeleton className="h-11 w-full rounded-sm" />;
}
