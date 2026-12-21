"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Copy } from "@/components/icons/i/copy";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import type { CronJobHealth } from "@/lib/cron/health";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

interface Health {
  appUrl: string;
  jobs: CronJobHealth[];
}

/**
 * Settings → Maintenance → Background jobs (N1): every scheduled job, what it
 * does, its schedule and URL, when it last ran and whether it keeps time; and
 * the lines a buyer pastes into their scheduler (a crontab, a container's
 * cron, or a hosted cron service calling the URLs with `CRON_SECRET`).
 *
 * Opening this page is a health check; nothing here is itself scheduled.
 */
export function BackgroundJobsPanel() {
  const tSafe = useFallbackTranslator(useTranslations());
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setHealth(await apiClient.get<Health>("/api/monitoring/cron-health"));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const crontab = health
    ? health.jobs
        .map((job) => `${job.schedule} curl -fsS -H "Authorization: Bearer $CRON_SECRET" ${health.appUrl}${job.path} > /dev/null`)
        .join("\n")
    : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`CRON_SECRET=<the value in your .env>\n${crontab}\n`);
      toast.success(tSafe("cronHealth.copied", "Copied"));
    } catch {
      toast.error(tSafe("cronHealth.copyFailed", "Could not copy; select the lines instead"));
    }
  };

  const when = (iso: string | null) =>
    iso ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : tSafe("cronHealth.never", "Never");

  return (
    <Card data-testid="background-jobs">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("cronHealth.panelTitle", "Background jobs")}</CardTitle>
          <CardDescription>
            {tSafe(
              "cronHealth.panelDesc",
              "Queued email and texts, reminders, digests, the clean-up and the nightly books check run when your scheduler calls these URLs with the CRON_SECRET from your .env. A job that stops is reported here, on the dashboard and in the bell.",
            )}
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} aria-label={tSafe("cronHealth.refresh", "Refresh")}>
          <RefreshCw className="size-4" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <p className="text-sm text-destructive">{tSafe("cronHealth.loadFailed", "Could not read the jobs' health.")}</p>
        ) : !health ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        ) : (
          <>
            <ul className="divide-y rounded-md border">
              {health.jobs.map((job) => {
                const bad = job.stale || job.failing;
                return (
                  <li key={job.job} className="flex flex-col gap-1 p-3 @xl:flex-row @xl:items-center @xl:gap-4" data-testid={`job-${job.job}`}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {bad ? (
                          <CircleAlert className="size-4 text-amber-600" aria-hidden />
                        ) : (
                          <CircleCheck className="size-4 text-emerald-600" aria-hidden />
                        )}
                        <code className="text-sm font-medium">{job.job}</code>
                        <Badge variant={bad ? "destructive" : "secondary"}>
                          {job.failing
                            ? tSafe("cronHealth.statusFailing", "Failing")
                            : job.stale
                              ? tSafe("cronHealth.statusStopped", "Not running")
                              : tSafe("cronHealth.statusOk", "Running")}
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{tSafe(`cronHealth.jobs.${job.job}`, job.description)}</p>
                      {job.lastError ? <p className="mt-1 break-words text-xs text-destructive">{job.lastError}</p> : null}
                    </div>
                    <div className="shrink-0 text-xs text-muted-foreground @xl:text-end">
                      <div>
                        <code>{job.schedule}</code> · <code className="break-all">{job.path}</code>
                      </div>
                      <div>{tSafe("cronHealth.lastRun", "Last run: {when}", { when: when(job.lastRunAt) })}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{tSafe("cronHealth.crontabTitle", "For your scheduler")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                  <Copy className="me-1.5 size-3.5" />
                  {tSafe("cronHealth.copy", "Copy")}
                </Button>
              </div>
              <pre className="max-w-full overflow-x-auto rounded-md bg-muted p-3 text-xs" dir="ltr" data-testid="crontab">
                {crontab}
              </pre>
              <p className="text-xs text-muted-foreground">
                {tSafe(
                  "cronHealth.crontabHint",
                  "Times are the server's clock. The daily digests wait for the hour set in Settings → Notifications, in the business's timezone, so calling them every hour is right.",
                )}
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
