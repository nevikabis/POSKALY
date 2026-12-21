"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Clock } from "@/components/icons/i/clock";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { SYSTEM_ACCOUNTS, type SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { ReliabilityReport } from "@/lib/accounting/reliability";
import { useMoney, useStatementText } from "@/components/accounting/statements/statement-ui";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

const formatWhen = (iso: string, locale: string) => {
  try {
    return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  } catch {
    return iso;
  }
};

/**
 * Accounting → Books check: the trial balance, what waits to be posted,
 * each closed month against its close, the control accounts against their
 * records, and, on request, every document through the posting rules. A
 * background job the books lean on that is not running is said first:
 * without it nothing here is repaired.
 */
export function ReliabilityView({ initial, canRepair, canSeeJobs }: { initial: ReliabilityReport; canRepair: boolean; canSeeJobs: boolean }) {
  const { text, locale, account } = useStatementText();
  const tSafe = useFallbackTranslator(useTranslations());
  const systemName = (key: SystemAccountKey) => (SYSTEM_ACCOUNTS[key] ? account({ name: SYSTEM_ACCOUNTS[key].name, systemKey: key }) : key);
  const money = useMoney();
  const [report, setReport] = useState(initial);
  const [running, setRunning] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = async (documents: boolean) => {
    setRunning(true);
    try {
      setReport(await apiClient.get<ReliabilityReport>(`/api/accounting/reliability?documents=${documents ? "1" : "0"}`));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.periods.failed", "That did not work")));
    } finally {
      setRunning(false);
    }
  };

  /** "Post now": a waiting posting by its key, or a document's missing journal by its kind and id. */
  const retry = async (id: string, body: { key: string } | { kind: string; sourceId: string }) => {
    setRetrying(id);
    try {
      await apiClient.post("/api/accounting/reliability/recoveries", body);
      toast.success(text("accounting.reliability.retried"));
      await load(report.documents.ran);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.manual.failed", "The journal was not posted")));
    } finally {
      setRetrying(null);
    }
  };

  const issues = report.issues.filter((issue) => issue.kind !== "recovery");
  // Gym & Club fixes (D18): the jobs box is for whoever can set the schedule up (Settings → Maintenance); anyone else is not told of it.
  const brokenJobs = canSeeJobs ? report.jobs.filter((job) => job.stale || job.failing) : [];
  const healthy = report.issues.length === 0 && report.trialBalance.balanced && brokenJobs.length === 0;
  const checked = Object.values(report.documents.checked).reduce((sum, value) => sum + value, 0);

  return (
    <PageShell data-testid="reliability">
      <PageHeader
        title={text("accounting.reliability.title")}
        description={text("accounting.reliability.checkedAt", { when: formatWhen(report.generatedAt, locale) })}
        status={
          healthy ? (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-success-ink">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {text("accounting.reliability.healthy")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-warning-ink">
              <TriangleAlert className="h-4 w-4" aria-hidden />
              {report.issues.length > 0 || !report.trialBalance.balanced
                ? text("accounting.reliability.issuesFound", { count: report.issues.length })
                : tSafe("cronHealth.title", "Background jobs need attention")}
            </span>
          )
        }
        primary={
          <Button type="button" onClick={() => load(true)} disabled={running} data-testid="reliability-run">
            <RefreshCw className={`h-4 w-4 ${running ? "animate-spin" : ""}`} aria-hidden />
            {running ? text("accounting.reliability.running") : text("accounting.reliability.run")}
          </Button>
        }
      />
      <p className="text-body text-ink-2">{text("accounting.reliability.subtitle")}</p>

      {brokenJobs.length > 0 ? (
        <section
          className="rounded-card border border-status-warning-line bg-status-warning-soft p-4 text-small"
          data-testid="reliability-jobs"
          aria-labelledby="reliability-jobs-title"
        >
          <div className="flex items-start gap-3">
            <CircleAlert className="mt-0.5 size-5 shrink-0 text-status-warning-ink" aria-hidden />
            <div className="min-w-0 flex-1 space-y-2">
              <h2 id="reliability-jobs-title" className="font-semibold text-foreground">
                {brokenJobs.every((job) => !job.lastRunAt)
                  ? tSafe("cronHealth.neverTitle", "Background jobs are not scheduled yet")
                  : tSafe("cronHealth.title", "Background jobs need attention")}
              </h2>
              <p className="text-ink-2">
                {tSafe(
                  "cronHealth.explain",
                  "Queued email and text messages, reminders, digests and the nightly books check run from a scheduler that calls this app's job URLs. Until it does, they do not happen.",
                )}
              </p>
              <ul className="space-y-2">
                {brokenJobs.map((job) => (
                  <li key={job.job}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {/* Gym & Club fixes (D18): what the job does, in plain words, never its raw name. */}
                      <span className="font-medium text-ink">{tSafe(`cronHealth.jobs.${job.job}`, job.description)}</span>
                      <span className="text-ink-2">
                        {job.failing
                          ? tSafe("cronHealth.failing", "fails every time ({count} in a row)", { count: job.consecutiveFailures })
                          : job.lastRunAt
                            ? tSafe("cronHealth.lastRan", "last ran {when}", { when: formatWhen(job.lastRunAt, locale) })
                            : tSafe("cronHealth.neverRan", "has never run")}
                      </span>
                    </div>
                    {job.lastError ? <p className="break-words text-caption text-status-danger-ink">{job.lastError}</p> : null}
                  </li>
                ))}
              </ul>
              {canSeeJobs ? (
                <Button asChild variant="secondary" size="sm">
                  <Link href="/settings/maintenance">
                    <Clock className="size-3.5" aria-hidden />
                    {tSafe("cronHealth.howTo", "See the schedule and how to set it up")}
                  </Link>
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <StatStrip>
        <StatStripCell
          label={text("accounting.reliability.trialBalance")}
          value={
            <span className={`inline-flex items-center gap-1 ${report.trialBalance.balanced ? "text-status-success-ink" : "text-status-danger-ink"}`}>
              {report.trialBalance.balanced ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
              {text(report.trialBalance.balanced ? "accounting.reliability.balanced" : "accounting.reliability.unbalanced")}
            </span>
          }
          hint={`${money(report.trialBalance.debit)} / ${money(report.trialBalance.credit)}`}
        />
        <StatStripCell label={text("accounting.reliability.journals")} value={report.journals} />
        <StatStripCell label={text("accounting.reliability.documents")} value={report.documents.ran ? checked : "—"} />
        <StatStripCell label={text("accounting.reliability.recoveries")} value={report.recoveries.length} />
      </StatStrip>
      {report.documents.stoppedEarly ? <p className="text-small text-status-warning-ink">{text("accounting.reliability.stoppedEarly")}</p> : null}

      <Card data-testid="reliability-issues">
        <CardHeader>
          <CardTitle>{text("accounting.reliability.issues")}</CardTitle>
        </CardHeader>
        <CardContent>
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{text("accounting.reliability.kind")}</TableHead>
                <TableHead>{text("accounting.reliability.detail")}</TableHead>
                <TableHead className="hidden text-end md:table-cell">{text("accounting.statements.amount")}</TableHead>
                <TableHead>{text("accounting.reliability.repair")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {issues.map((issue, index) => (
                <TableRow key={`${issue.kind}-${issue.key ?? ""}-${index}`} className="align-top">
                  <TableCell>
                    <span className={issue.severity === "error" ? "font-medium text-status-danger-ink" : "font-medium text-status-warning-ink"}>
                      {text(`accounting.reliability.kinds.${issue.kind}`)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="break-words">{issue.detail}</div>
                    <div className="text-caption text-ink-3">
                      {issue.journal?.id ? (
                        <Link href={`/accounting/journals/${issue.journal.id}`} className="font-mono hover:underline">
                          {issue.journal.number}
                        </Link>
                      ) : issue.journal?.number ? (
                        <span className="font-mono">{issue.journal.number}</span>
                      ) : null}
                      {issue.key ? <span className="ms-2 break-all font-mono">{issue.key}</span> : null}
                      {issue.account ? (
                        <span className="ms-2">
                          {issue.account.code ? `${issue.account.code} ` : ""}
                          {issue.account.name ? account({ name: issue.account.name, systemKey: issue.account.systemKey ?? null }) : issue.account.systemKey ? systemName(issue.account.systemKey) : ""}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-end tabular-nums md:table-cell">{issue.amount === undefined ? "" : money(issue.amount)}</TableCell>
                  <TableCell>
                    <div>{text(`accounting.reliability.repairs.${issue.repair}`)}</div>
                    {issue.command ? <code className="block break-all text-caption text-ink-3">{issue.command}</code> : null}
                    {canRepair && issue.kind === "missing" && issue.source && issue.sourceId ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="mt-1"
                        disabled={retrying !== null}
                        onClick={() => retry(`${issue.source}:${issue.sourceId}`, { kind: issue.source!, sourceId: issue.sourceId! })}
                        data-testid="reliability-post-missing"
                      >
                        {text("accounting.reliability.retry")}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              {issues.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-6 text-center text-small text-ink-3">
                    {text("accounting.reliability.noIssues")}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </TableFrame>
        </CardContent>
      </Card>

      <Card data-testid="reliability-recoveries">
        <CardHeader>
          <CardTitle>{text("accounting.reliability.recoveries")}</CardTitle>
          <p className="text-small text-ink-2">{text("accounting.reliability.recoveriesHint")}</p>
        </CardHeader>
        <CardContent>
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{text("accounting.reliability.source")}</TableHead>
                <TableHead className="text-end">{text("accounting.reliability.attempts")}</TableHead>
                <TableHead className="hidden md:table-cell">{text("accounting.reliability.nextAttempt")}</TableHead>
                <TableHead>{text("accounting.reliability.lastError")}</TableHead>
                {canRepair ? <TableHead /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.recoveries.map((row) => (
                <TableRow key={row.key} className="align-top">
                  <TableCell className="break-all font-mono text-caption">{row.key}</TableCell>
                  <TableCell className="text-end tabular-nums">{row.attempts}</TableCell>
                  <TableCell className="hidden whitespace-nowrap md:table-cell">{formatWhen(row.nextAttemptAt, locale)}</TableCell>
                  <TableCell className="break-words text-caption text-ink-3">{row.error}</TableCell>
                  {canRepair ? (
                    <TableCell className="text-end">
                      <Button type="button" size="sm" variant="secondary" disabled={retrying !== null} onClick={() => retry(row.key, { key: row.key })}>
                        {text("accounting.reliability.retry")}
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
              {report.recoveries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={canRepair ? 5 : 4} className="py-6 text-center text-small text-ink-3">
                    {text("accounting.reliability.noRecoveries")}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </TableFrame>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card data-testid="reliability-periods">
          <CardHeader>
            <CardTitle>{text("accounting.reliability.closedPeriods")}</CardTitle>
            <p className="text-small text-ink-2">{text("accounting.reliability.closedPeriodsHint")}</p>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableHeader>
                <TableRow>
                  <TableHead>{text("accounting.taxReport.month")}</TableHead>
                  <TableHead className="text-end">{text("accounting.reliability.snapshot")}</TableHead>
                  <TableHead className="text-end">{text("accounting.reliability.now")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.closedPeriods.map((period) => (
                  <TableRow key={period.label}>
                    <TableCell className="font-mono text-caption">{period.label}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(period.snapshot.net)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(period.now.net)}</TableCell>
                    <TableCell className={`text-caption font-medium ${period.matches ? "text-status-success-ink" : "text-status-danger-ink"}`}>
                      {text(period.matches ? "accounting.reliability.matches" : "accounting.reliability.differs")}
                    </TableCell>
                  </TableRow>
                ))}
                {report.closedPeriods.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-6 text-center text-small text-ink-3">
                      {text("accounting.reliability.noClosedPeriods")}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
        <Card data-testid="reliability-controls">
          <CardHeader>
            <CardTitle>{text("accounting.reliability.controls")}</CardTitle>
            <p className="text-small text-ink-2">{text("accounting.reliability.controlsHint")}</p>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableHeader>
                <TableRow>
                  <TableHead>{text("accounting.statements.account")}</TableHead>
                  <TableHead className="text-end">{text("accounting.reliability.books")}</TableHead>
                  <TableHead className="text-end">{text("accounting.reliability.records")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.controls.map((control) => (
                  <TableRow key={control.key} className="align-top">
                    <TableCell>
                      {systemName(control.account)}
                      {control.note ? <span className="block text-caption text-ink-3">{control.note}</span> : null}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{money(control.books)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(control.subLedger)}</TableCell>
                    <TableCell className={`text-caption font-medium ${control.matches ? "text-status-success-ink" : "text-status-danger-ink"}`}>
                      {text(control.matches ? "accounting.reliability.matches" : "accounting.reliability.differs")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{text("accounting.reliability.commands")}</CardTitle>
          <p className="text-small text-ink-2">{text("accounting.reliability.commandsHint")}</p>
        </CardHeader>
        <CardContent className="space-y-1">
          <code className="block break-all rounded-control bg-muted px-3 py-2 text-caption">pnpm accounting:reconcile --dry-run</code>
          <code className="block break-all rounded-control bg-muted px-3 py-2 text-caption">pnpm accounting:reconcile</code>
          <code className="block break-all rounded-control bg-muted px-3 py-2 text-caption">pnpm accounting:reconcile --rebuild --kind=sale</code>
        </CardContent>
      </Card>
    </PageShell>
  );
}
