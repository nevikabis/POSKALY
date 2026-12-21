"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Package } from "@/components/icons/i/package";
import { Plus } from "@/components/icons/i/plus";
import { Wrench } from "@/components/icons/i/wrench";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { StatusMark } from "@/components/patterns/status-mark";
import { StatusTimeline, type StatusStep, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";
import { addAttachment, addLine, assignJob, billTime, cancelVisit, editJob, getJob, getSettings, moveJob, removeLine, settleJob, startTimer, stopTimer, type JobCard, type JobSettings } from "./jobs-client";
import { AnswerDialog, CancelJobDialog, DepositDialog, HandOverDialog, PlanVisitDialog, SendQuoteDialog } from "./job-modals";
import { ProductPicker, StaffSelect, type PickedProduct } from "./job-pickers";
import { slaLook } from "./job-ui";
import { JobVehicleLinker, useJobVehicle, useVehiclesOpen } from "./job-vehicle";
import { durationOf, formatDay, formatDayTime, num, relativeTime } from "./jobs-format";
import { JOB_QUOTE_STATES, JOB_QUOTE_WORDS, JOB_STAGES, JOB_STAGE_WORDS, JOB_VISIT_STATES, JOB_VISIT_WORDS, type JobStageKey } from "./states";
import { PageShell } from "@/components/common/page-shell";

type Load = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; job: JobCard };
type Dialogs = "quote" | "answer" | "handover" | "visit" | "cancel" | "deposit" | "assign" | "edit" | "part" | "labour" | null;

export interface JobRecordGates {
  canUpdate: boolean;
  canManage: boolean;
  canQuote: boolean;
  canComplete: boolean;
  canCreate: boolean;
}

const STEP_ORDER: JobStageKey[] = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress", "ready", "collected"];

/**
 * SV16 Job record (`/jobs/[id]`), archetype A2: header, K14 steps, stat strip and tabs (Overview, Work, Visits, Photos and
 * files, Quote, History). One Primary by stage (Start diagnosis, Send quote, Record answer, Parts are here, Mark ready, Hand
 * over); lines added after approval that raise the total turn it into "Send revised quote". The modals are SV17 to SV20 and
 * Cancel and Deposit (job-modals.tsx). Gates: `jobs.view` for the page; each action its key (`gates`), the server's too.
 */
export function JobRecord({ id, gates }: { id: string; gates: JobRecordGates }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const params = useSearchParams();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [settings, setSettings] = useState<JobSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("overview");
  const vehiclesOpen = useVehiclesOpen();
  const [vehicleVersion, setVehicleVersion] = useState(0);
  const jobVehicle = useJobVehicle(id, vehiclesOpen, vehicleVersion);

  const reload = useCallback(() => {
    getJob(id)
      .then((job) => setLoad({ state: "ready", job }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Jobs.loadFailed", "Could not load this")), ...(error instanceof ApiClientError ? { status: error.status } : {}) }));
  }, [id, tSafe]);
  useEffect(reload, [reload]);
  useEffect(() => {
    getSettings().then(setSettings).catch(() => setSettings(null));
  }, []);
  const loaded = load.state === "ready";
  useEffect(() => {
    // Once, when the record first loads after "Create job and take deposit".
    if (loaded && params.get("deposit") && load.state === "ready" && !load.job.deposit.receiptId && gates.canCreate) setDialog("deposit");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const set = (job: JobCard) => setLoad({ state: "ready", job });
  const run = async (action: () => Promise<JobCard>) => {
    setBusy(true);
    try {
      set(await action());
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };

  if (load.state === "loading") {
    return (
      <div className="mx-auto w-full max-w-[1200px] space-y-4 px-4 py-6 sm:px-6 lg:px-8" aria-busy="true" data-testid="job-loading">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8">
        {load.status === 404 ? (
          <EmptyState
            kind="empty"
            icon={<Wrench />}
            title={tSafe("cg3Jobs.notFound", "We could not find this job")}
            primary={
              <Button asChild variant="outline">
                <Link href="/jobs">{tSafe("cg3Jobs.backToJobs", "Back to jobs")}</Link>
              </Button>
            }
          />
        ) : (
          <EmptyState kind="error" title={tSafe("cg3Jobs.errorTitle", "Could not load this")} description={load.message} onRetry={reload} retryLabel={tSafe("cg3Jobs.retry", "Try again")} />
        )}
      </div>
    );
  }

  const job = load.job;
  const finished = job.stage === "collected" || job.stage === "cancelled";
  const sla = slaLook(job.sla, tSafe);
  const stageEntry = JOB_STAGES[job.stage];
  const hasParts = job.partsTotal > 0 || job.stage === "waiting_parts" || job.history.some((h) => h.stage === "waiting_parts");
  const stepIds = STEP_ORDER.filter((stage) => stage !== "waiting_parts" || hasParts);
  const current = stepIds.indexOf(job.stage === "cancelled" ? "received" : job.stage);
  const steps: StatusStep[] = stepIds.map((stage, index) => ({
    id: stage,
    label: stage === "awaiting_approval" ? tSafe("cg3Jobs.step.approval", "Approval") : stage === "waiting_parts" ? tSafe("cg3Jobs.step.parts", "Parts") : tSafe(JOB_STAGES[stage].labelKey, JOB_STAGE_WORDS[stage]),
    state: index < current ? "done" : index === current ? "current" : "later",
  }));
  const revise = job.needsRevisedQuote && (job.stage === "in_progress" || job.stage === "waiting_parts");
  const editable = !finished && !job.handoverSale;

  const button = (text: string, onClick: () => void, testid: string, show = true) =>
    show ? (
      <Button onClick={onClick} disabled={busy} data-testid={testid}>
        {text}
      </Button>
    ) : null;
  let primary: React.ReactNode = null;
  if (!finished) {
    if (revise) primary = button(tSafe("cg3Jobs.action.reviseQuote", "Send revised quote"), () => setDialog("quote"), "job-primary-revise", gates.canQuote);
    else if (job.stage === "received") primary = button(tSafe("cg3Jobs.action.startDiagnosis", "Start diagnosis"), () => void run(() => moveJob(job.id, { to: "diagnosing" })), "job-primary-diagnose", gates.canUpdate);
    else if (job.stage === "diagnosing") primary = button(tSafe("cg3Jobs.action.sendQuote", "Send quote"), () => setDialog("quote"), "job-primary-quote", gates.canQuote);
    else if (job.stage === "awaiting_approval") primary = button(tSafe("cg3Jobs.action.recordAnswer", "Record answer"), () => setDialog("answer"), "job-primary-answer", gates.canQuote);
    else if (job.stage === "waiting_parts") primary = button(tSafe("cg3Jobs.action.partsHere", "Parts are here"), () => void run(() => moveJob(job.id, { to: "in_progress" })), "job-primary-parts", gates.canUpdate);
    else if (job.stage === "in_progress") primary = button(tSafe("cg3Jobs.action.markReady", "Mark ready"), () => void run(() => moveJob(job.id, { to: "ready", tellCustomer: true })), "job-primary-ready", gates.canUpdate);
    else if (job.stage === "ready" && job.handoverSale) primary = button(tSafe("cg3Jobs.action.checkPayment", "Check payment"), () => void run(() => settleJob(job.id)), "job-primary-check", gates.canComplete);
    else if (job.stage === "ready") primary = button(tSafe("cg3Jobs.action.handOver", "Hand over"), () => setDialog("handover"), "job-primary-handover", gates.canComplete);
  }

  const more = !finished ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label={tSafe("cg3Jobs.more", "More actions")} data-testid="job-more">
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {gates.canUpdate ? <DropdownMenuItem onSelect={() => setDialog("edit")}>{tSafe("cg3Jobs.edit", "Edit problem and fault")}</DropdownMenuItem> : null}
        {gates.canManage ? <DropdownMenuItem onSelect={() => setDialog("assign")}>{tSafe("cg3Jobs.assign", "Assign")}</DropdownMenuItem> : null}
        {job.stage === "diagnosing" && gates.canUpdate ? <DropdownMenuItem onSelect={() => void run(() => moveJob(job.id, { to: "in_progress", skipQuote: true }))}>{tSafe("cg3Jobs.action.skipQuote", "Skip the quote")}</DropdownMenuItem> : null}
        {gates.canCreate && !job.deposit.receiptId ? <DropdownMenuItem onSelect={() => setDialog("deposit")}>{tSafe("cg3Jobs.deposit.title", "Take a deposit")}</DropdownMenuItem> : null}
        {gates.canManage ? <DropdownMenuItem onSelect={() => setDialog("visit")}>{tSafe("cg3Jobs.visit.title", "Plan visit")}</DropdownMenuItem> : null}
        {gates.canManage && job.stage !== "ready" ? (
          <DropdownMenuItem className="text-status-danger-ink" onSelect={() => setDialog("cancel")}>
            {tSafe("cg3Jobs.cancelJob.confirm", "Cancel job")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : undefined;

  const entries: StatusTimelineEntry[] = job.history.map((event) => ({
    id: event.id,
    at: event.at,
    atDisplay: relativeTime(event.at, locale),
    atTitle: formatDayTime(event.at, locale),
    day: formatDay(event.at, locale),
    kind: event.kind === "stage" ? "status" : "event",
    text: event.text,
    ...(event.actorName ? { actor: { name: event.actorName } } : {}),
    ...(event.stage ? { status: JOB_STAGES[event.stage] } : {}),
    ...(event.channel ? { channel: event.channel } : {}),
  }));

  return (
    <PageShell width="record" data-testid="job-record">
      <RecordHeader
        thumb={
          <IconTile icon={<Wrench aria-hidden />} size="lg" className="size-14 rounded-card" />
        }
        title={job.title}
        status={<StatusMark entry={stageEntry} look="pill" label={tSafe(stageEntry.labelKey, JOB_STAGE_WORDS[job.stage])} />}
        meta={
          <>
            <span className="font-mono">{job.number}</span>
            {" · "}
            <Link href={`/customers/${job.customer.id}`} className="underline-offset-4 hover:underline">
              {job.customer.name}
            </Link>
            {job.customer.phone ? ` · ${job.customer.phone}` : ""}
            {" · "}
            {tSafe("cg3Jobs.takenIn", "taken in {date} by {name}", { date: formatDay(job.takenInAt, locale), name: job.takenInBy.name })}
          </>
        }
        actions={
          <Button variant="outline" onClick={() => window.print()}>
            {tSafe("cg3Jobs.print", "Print")}
          </Button>
        }
        more={more}
        primary={primary}
      >
        <StatStrip>
          <StatStripCell strong label={tSafe("cg3Jobs.stat.quote", "Quote")} value={fp(num(job.totals.total))} />
          <StatStripCell label={tSafe("cg3Jobs.stat.paid", "Paid")} value={fp(num(job.paid))} />
          <StatStripCell label={tSafe("cg3Jobs.stat.balance", "Balance")} value={fp(num(job.balance))} />
          <StatStripCell label={tSafe("cg3Jobs.stat.due", "Due")} value={job.dueAt ? formatDay(job.dueAt, locale) : "–"} hint={sla?.label} />
        </StatStrip>
      </RecordHeader>

      {job.stage === "cancelled" ? (
        <p className="rounded-control border border-border bg-muted px-4 py-3 text-small text-ink-2" role="status">
          {tSafe("cg3Jobs.cancelledNote", "Cancelled on {date}: {reason}", { date: formatDay(job.cancelledAt, locale), reason: job.cancelReason ?? "" })}
        </p>
      ) : null}
      {job.outcome === "not_repaired" && job.stage !== "cancelled" ? (
        <p className="rounded-control border border-border bg-muted px-4 py-3 text-small text-ink-2" role="status">
          {tSafe("cg3Jobs.notRepaired", "Not repaired")}
        </p>
      ) : null}
      {job.handoverSale && num(job.handoverSale.due) > 0 ? (
        <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-4 py-3 text-small text-status-warning-ink" role="status">
          {tSafe("cg3Jobs.owes", "Sale {number} is on the customer's account: {due} to pay.", { number: job.handoverSale.number, due: fp(num(job.handoverSale.due)) })}{" "}
          <Link href={`/sales/${job.handoverSale.id}`} className="underline">
            {tSafe("cg3Jobs.openSale", "Open the sale")}
          </Link>
        </p>
      ) : null}

      <StatusTimeline variant="steps" steps={steps} />

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="overview">{tSafe("cg3Jobs.tab.overview", "Overview")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="work">{tSafe("cg3Jobs.tab.work", "Work")}</UnderlineTabsTrigger>
          {job.isField || job.visits.length > 0 ? (
            <UnderlineTabsTrigger value="visits" count={job.visits.length}>
              {tSafe("cg3Jobs.tab.visits", "Visits")}
            </UnderlineTabsTrigger>
          ) : null}
          <UnderlineTabsTrigger value="photos" count={job.attachments.length}>
            {tSafe("cg3Jobs.tab.photos", "Photos and files")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="quote">{tSafe("cg3Jobs.tab.quote", "Quote")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="history">{tSafe("cg3Jobs.tab.history", "History")}</UnderlineTabsTrigger>
        </UnderlineTabsList>

        <TabsContent value="overview" className="grid gap-4 pt-4 md:grid-cols-2">
          <section className="space-y-2 rounded-card border border-border bg-card p-5 shadow-card">
            <h2 className="text-title-2">{tSafe("cg3Jobs.form.item", "Item")}</h2>
            <dl className="space-y-1 text-body">
              {jobVehicle ? (
                <Row
                  label={tSafe("jobVehicle.vehicle", "Vehicle")}
                  value={
                    <span data-testid="job-vehicle">
                      {jobVehicle.customerVehicleId ? (
                        <Link href="/auto-parts/customers" className="underline-offset-4 hover:underline">
                          {jobVehicle.label ?? "–"}
                        </Link>
                      ) : (
                        jobVehicle.label ?? "–"
                      )}
                      {jobVehicle.odometerKm !== null ? ` · ${tSafe("jobVehicle.km", "{km} km", { km: new Intl.NumberFormat(locale).format(jobVehicle.odometerKm) })}` : ""}
                    </span>
                  }
                />
              ) : jobVehicle === null && gates.canUpdate && !finished ? (
                <Row
                  label={tSafe("jobVehicle.vehicle", "Vehicle")}
                  value={<JobVehicleLinker jobId={job.id} customerId={job.customer.id} onLinked={() => setVehicleVersion((version) => version + 1)} />}
                />
              ) : null}
              <Row label={tSafe("cg3Jobs.form.makeModel", "Make and model")} value={job.item.name ?? "–"} />
              <Row label={tSafe("cg3Jobs.form.serial", "Serial or IMEI")} value={job.item.serial ? <span className="font-mono">{job.item.serial}</span> : "–"} />
              <Row label={tSafe("cg3Jobs.form.accessories", "Accessories left")} value={job.item.accessories.length ? job.item.accessories.join(", ") : "–"} />
              <Row label={tSafe("cg3Jobs.form.condition", "Condition")} value={job.item.condition ?? "–"} />
            </dl>
            {job.warrantyClaimId ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.warrantyClaim", "A warranty claim is open for this item.")}</p> : null}
          </section>
          <section className="space-y-2 rounded-card border border-border bg-card p-5 shadow-card">
            <div className="flex items-center justify-between">
              <h2 className="text-title-2">{tSafe("cg3Jobs.form.problem", "Problem")}</h2>
              {gates.canUpdate && !finished ? (
                <Button variant="ghost" size="sm" onClick={() => setDialog("edit")}>
                  {tSafe("cg3Jobs.editShort", "Edit")}
                </Button>
              ) : null}
            </div>
            <dl className="space-y-1 text-body">
              <Row label={tSafe("cg3Jobs.form.complaint", "What the customer says")} value={job.complaint ?? "–"} />
              <Row label={tSafe("cg3Jobs.fault", "Fault found")} value={job.fault ?? "–"} />
              <Row label={tSafe("cg3Jobs.diagnosis", "Diagnosis")} value={job.diagnosis ?? "–"} />
            </dl>
          </section>
        </TabsContent>

        <TabsContent value="work" className="space-y-6 pt-4">
          <section className="space-y-3 rounded-card border border-border bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-title-2">{tSafe("cg3Jobs.work.partsLabour", "Parts and labour")}</h2>
              {gates.canManage && editable ? (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setDialog("part")} data-testid="job-add-part">
                    <Package className="me-1.5 size-4" aria-hidden />
                    {tSafe("cg3Jobs.work.addPart", "Add part")}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setDialog("labour")} data-testid="job-add-labour">
                    <Plus className="me-1.5 size-4" aria-hidden />
                    {tSafe("cg3Jobs.work.addLabour", "Add labour")}
                  </Button>
                </div>
              ) : null}
            </div>
            {job.lines.length === 0 ? (
              <EmptyState kind="empty" size="sm" title={tSafe("cg3Jobs.work.noLines", "No parts or labour yet")} description={tSafe("cg3Jobs.work.noLinesHelp", "Add what the work needs, then send the quote.")} />
            ) : (
              <TableFrame tableClassName="min-w-[640px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>{tSafe("cg3Jobs.col.item", "Item")}</TableHead>
                    <TableHead className="text-end">{tSafe("cg3Jobs.col.qty", "Qty or hours")}</TableHead>
                    <TableHead className="text-end">{tSafe("cg3Jobs.col.price", "Price")}</TableHead>
                    <TableHead className="text-end">{tSafe("cg3Jobs.col.total", "Total")}</TableHead>
                    <TableHead>{tSafe("cg3Jobs.col.stock", "Stock")}</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {job.lines.map((line) => (
                    <TableRow key={line.id} data-testid="job-line">
                      <TableCell>
                        {line.kind === "part" ? <Package className="size-4 text-ink-2" aria-label={tSafe("cg3Jobs.work.part", "Part")} /> : <Wrench className="size-4 text-ink-2" aria-label={tSafe("cg3Jobs.work.labour", "Labour")} />}
                      </TableCell>
                      <TableCell>
                        {line.label}
                        {line.afterApproval ? <span className="ms-2 text-small text-status-warning-ink">{tSafe("cg3Jobs.work.afterApproval", "after approval")}</span> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{num(line.qty)}</TableCell>
                      <TableCell className="text-end tabular-nums">{fp(num(line.unitPrice))}</TableCell>
                      <TableCell className="text-end tabular-nums">{fp(num(line.total))}</TableCell>
                      <TableCell className="text-small">
                        {line.kind === "part" && line.stock === "reserved" ? <span className="text-status-info-ink">{tSafe("cg3Jobs.work.reserved", "Reserved")}</span> : null}
                        {line.kind === "part" && line.stock === "short" ? <span className="text-status-warning-ink">{tSafe("cg3Jobs.work.short", "Short {n}", { n: num(line.short) })}</span> : null}
                      </TableCell>
                      <TableCell>
                        {gates.canManage && editable ? (
                          <Button variant="ghost" size="sm" onClick={() => void run(() => removeLine(job.id, line.id))} aria-label={tSafe("cg3Jobs.work.remove", "Remove {name}", { name: line.label })}>
                            ×
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell colSpan={4} className="text-end text-small text-ink-2">
                      {tSafe("cg3Jobs.work.parts", "Parts")} {fp(num(job.totals.parts))} · {tSafe("cg3Jobs.work.labour", "Labour")} {fp(num(job.totals.labour))}
                    </TableCell>
                    <TableCell className="text-end font-semibold tabular-nums">{fp(num(job.totals.total))}</TableCell>
                    <TableCell colSpan={2} />
                  </TableRow>
                </TableBody>
              </TableFrame>
            )}
            <p className="text-small text-ink-2">{tSafe("cg3Jobs.work.foot", "Parts leave stock when the job is handed over.")}</p>
            {job.needsRevisedQuote ? (
              <p className="text-small text-status-warning-ink" role="status">
                {tSafe("cg3Jobs.work.revised", "The lines now cost more than the customer approved. Send a revised quote.")}
              </p>
            ) : null}
          </section>

          <section className="space-y-3 rounded-card border border-border bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-title-2">{tSafe("cg3Jobs.work.time", "Time")}</h2>
              {gates.canUpdate && !finished ? (
                job.runningTimer ? (
                  <Button variant="outline" size="sm" onClick={() => void run(() => stopTimer(job.id, job.runningTimer!.id))}>
                    {tSafe("cg3Jobs.work.stop", "Stop")}
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => void run(() => startTimer(job.id))}>
                    {tSafe("cg3Jobs.work.startTimer", "Start timer")}
                  </Button>
                )
              ) : null}
            </div>
            {job.timers.length === 0 ? (
              <p className="text-small text-ink-2">{tSafe("cg3Jobs.work.noTime", "No time logged yet")}</p>
            ) : (
              <ul className="divide-y divide-border text-small">
                {job.timers.map((timer) => (
                  <li key={timer.id} className="flex items-center justify-between gap-3 py-2">
                    <span>
                      {timer.staffName} · {formatDayTime(timer.startedAt, locale)}
                      {timer.endedAt ? ` – ${formatDayTime(timer.endedAt, locale)}` : ""}
                    </span>
                    <span className="tabular-nums">{timer.endedAt ? durationOf(timer.minutes ?? 0) : <span className="text-status-success-ink">{tSafe("cg3Jobs.work.running", "Running")}</span>}</span>
                  </li>
                ))}
              </ul>
            )}
            {job.minutesLogged > 0 ? <TimeBill onBill={(rate) => run(() => billTime(job.id, rate))} total={durationOf(job.minutesLogged)} canBill={gates.canManage && editable} /> : null}
          </section>
        </TabsContent>

        <TabsContent value="visits" className="space-y-3 pt-4">
          {gates.canManage && !finished ? (
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => setDialog("visit")}>
                {tSafe("cg3Jobs.visit.title", "Plan visit")}
              </Button>
            </div>
          ) : null}
          {job.visits.length === 0 ? (
            <EmptyState kind="empty" size="sm" title={tSafe("cg3Jobs.visits.none", "No visits yet")} />
          ) : (
            <ul className="divide-y divide-border rounded-card border border-border bg-card">
              {job.visits.map((visit) => (
                <li key={visit.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-body">
                      {formatDayTime(visit.startsAt, locale)} – {formatDayTime(visit.endsAt, locale)}
                    </p>
                    <p className="text-small text-ink-2">
                      {visit.technician?.name ?? tSafe("cg3Jobs.unassigned", "Unassigned")}
                      {visit.address ? ` · ${visit.address}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusMark entry={JOB_VISIT_STATES[visit.status]} look="cell" label={tSafe(JOB_VISIT_STATES[visit.status].labelKey, JOB_VISIT_WORDS[visit.status])} />
                    {gates.canManage && (visit.status === "planned" || visit.status === "missed") ? (
                      <Button variant="ghost" size="sm" onClick={() => void run(() => cancelVisit(job.id, visit.id))}>
                        {tSafe("cg3Jobs.cancel", "Cancel")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>

        <TabsContent value="photos" className="pt-4">
          <Photos job={job} canAdd={gates.canUpdate && job.stage !== "cancelled"} onChange={set} />
        </TabsContent>

        <TabsContent value="quote" className="space-y-4 pt-4">
          {job.quotes.length === 0 ? (
            <EmptyState kind="empty" size="sm" title={tSafe("cg3Jobs.quote.none", "No quote sent yet")} description={tSafe("cg3Jobs.quote.noneHelp", "Add the parts and labour, then send a quote.")} />
          ) : (
            job.quotes.map((quote, index) => (
              <section key={quote.id} className={`space-y-2 rounded-card border border-border bg-card p-5 shadow-card ${index > 0 ? "opacity-80" : ""}`} data-testid="job-quote-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-title-2">{tSafe("cg3Jobs.quote.versionTitle", "{ref} · quote {n}", { ref: job.number, n: quote.version })}</h2>
                  <StatusMark entry={JOB_QUOTE_STATES[quote.status]} look="pill" label={tSafe(JOB_QUOTE_STATES[quote.status].labelKey, JOB_QUOTE_WORDS[quote.status])} detail={quote.status === "viewed" && quote.viewedAt ? `· ${relativeTime(quote.viewedAt, locale)}` : undefined} />
                </div>
                <ul className="divide-y divide-border text-small">
                  {quote.lines.map((line, lineIndex) => (
                    <li key={lineIndex} className="flex justify-between gap-3 py-1.5">
                      <span>{line.label}</span>
                      <span className="tabular-nums">{fp(num(line.total))}</span>
                    </li>
                  ))}
                </ul>
                <p className="flex justify-between text-body font-semibold">
                  <span>{tSafe("cg3Jobs.quote.total", "Total")}</span>
                  <span className="tabular-nums">{fp(num(quote.total))}</span>
                </p>
                {quote.validUntil ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.quote.validUntilOn", "Valid until {date}", { date: formatDay(quote.validUntil, locale) })}</p> : null}
                {index === 0 && quote.status !== "replaced" ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const handle = window.location.pathname.split("/")[2] ?? "";
                        void navigator.clipboard?.writeText(`${window.location.origin}/${handle}/job-quote/${quote.token}`);
                        toast.success(tSafe("cg3Jobs.quote.copied", "Link copied"));
                      }}
                    >
                      {tSafe("cg3Jobs.quote.copyLink", "Copy link")}
                    </Button>
                    {gates.canQuote && !finished && quote.status !== "approved" ? (
                      <Button variant="outline" size="sm" onClick={() => setDialog("quote")}>
                        {tSafe("cg3Jobs.quote.revise", "Revise quote")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ))
          )}
        </TabsContent>

        <TabsContent value="history" className="pt-4">
          <StatusTimeline entries={entries} title={tSafe("cg3Jobs.tab.history", "History")} />
        </TabsContent>
      </Tabs>

      {dialog === "quote" ? <SendQuoteDialog job={job} open onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "answer" ? <AnswerDialog job={job} open onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "handover" ? <HandOverDialog job={job} open onClose={() => setDialog(null)} onDone={set} askSignature={settings?.askSignature ?? false} defaultWarrantyDays={settings?.defaultWarrantyDays ?? 0} /> : null}
      {dialog === "visit" ? <PlanVisitDialog job={job} open onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "cancel" ? <CancelJobDialog job={job} open onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "deposit" ? <DepositDialog job={job} open onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "assign" ? <AssignDialog job={job} onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "edit" ? <EditDialog job={job} onClose={() => setDialog(null)} onDone={set} /> : null}
      {dialog === "part" || dialog === "labour" ? <LineDialog job={job} kind={dialog === "part" ? "part" : "labour"} onClose={() => setDialog(null)} onDone={set} /> : null}
    </PageShell>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-3">
      <dt className="text-small text-ink-2">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

function TimeBill({ onBill, total, canBill }: { onBill: (rate: number) => Promise<void>; total: string; canBill: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency } = useCurrency();
  const [rate, setRate] = useState<number | undefined>(undefined);
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-small">
      <span className="text-ink-2">{total}</span>
      {canBill ? (
        <>
          <div className="w-40">
            <CurrencyNumberInput currencySymbol={currency.symbol} value={rate} min={0} onValueChange={setRate} aria-label={tSafe("cg3Jobs.work.hourly", "Hourly rate")} />
          </div>
          <Button variant="outline" size="sm" disabled={rate === undefined} onClick={() => void onBill(rate ?? 0)}>
            {tSafe("cg3Jobs.work.addAsLabour", "Add as labour")}
          </Button>
        </>
      ) : null}
    </div>
  );
}

type Tag = JobCard["attachments"][number]["tag"];

/** Photos and files (SV16): K11 with the tags Before, Fault, After and Proof; a file is uploaded, then the job records its id. */
function Photos({ job, canAdd, onChange }: { job: JobCard; canAdd: boolean; onChange: (job: JobCard) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<AttachmentItem[]>([]);
  useEffect(() => {
    let live = true;
    for (const attachment of job.attachments) {
      if (urls[attachment.storageKey]) continue;
      native(api.GET("/api/v1/files/{id}", { params: { path: { id: attachment.storageKey } } }))
        .then((file) => live && setUrls((current) => ({ ...current, [attachment.storageKey]: (file.publicUrl ?? file.url) as string })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.attachments]);
  const items: AttachmentItem[] = [
    ...job.attachments.map((a) => ({ id: a.id, kind: a.kind, url: urls[a.storageKey] ?? "", ...(urls[a.storageKey] ? { thumbUrl: urls[a.storageKey] } : {}), name: a.name, size: a.size, tag: a.tag })),
    ...uploading,
  ];
  const onAdd = async (files: File[], tag?: string) => {
    for (const file of files) {
      const temp = `up-${Date.now()}-${file.name}`;
      setUploading((current) => [...current, { id: temp, kind: file.type.startsWith("image/") ? "image" : "file", url: "", name: file.name, size: file.size, ...(tag ? { tag } : {}), state: "uploading", progress: 0 }]);
      try {
        const stored = await uploadFile(file);
        const next = await addAttachment(job.id, { tag: ((tag ?? "before").toLowerCase() as Tag), storageKey: stored._id, name: stored.filename ?? file.name, size: stored.size ?? file.size, contentType: stored.mimeType ?? file.type });
        onChange(next);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("cg3Jobs.uploadFailed", "Could not upload this file")));
      } finally {
        setUploading((current) => current.filter((item) => item.id !== temp));
      }
    }
  };
  return <AttachmentStrip label={tSafe("cg3Jobs.tab.photos", "Photos and files")} help={tSafe("cg3Jobs.photosHelp", "Photos of the item as it came in")} items={items} tags={["Before", "Fault", "After", "Proof"]} onAdd={onAdd} onRemove={() => undefined} readOnly={!canAdd} camera />;
}

function EditDialog({ job, onClose, onDone }: { job: JobCard; onClose: () => void; onDone: (job: JobCard) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [complaint, setComplaint] = useState(job.complaint ?? "");
  const [fault, setFault] = useState(job.fault ?? "");
  const [diagnosis, setDiagnosis] = useState(job.diagnosis ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      onDone(await editJob(job.id, { complaint, fault: fault || null, diagnosis: diagnosis || null }));
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.edit", "Edit problem and fault")}</DialogTitle>
          <DialogDescription>{job.number}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="edit-complaint">{tSafe("cg3Jobs.form.complaint", "What the customer says")}</Label>
            <Textarea id="edit-complaint" rows={3} value={complaint} onChange={(event) => setComplaint(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-fault">{tSafe("cg3Jobs.fault", "Fault found")}</Label>
            <Textarea id="edit-fault" rows={2} value={fault} onChange={(event) => setFault(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-diagnosis">{tSafe("cg3Jobs.diagnosis", "Diagnosis")}</Label>
            <Textarea id="edit-diagnosis" rows={2} value={diagnosis} onChange={(event) => setDiagnosis(event.target.value)} />
          </div>
          {error ? (
            <p className="text-small text-status-danger-ink" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={save} disabled={busy || !complaint.trim()}>
            {tSafe("cg3Jobs.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Add part or Add labour: a part from the catalogue (the price and name come with it), labour a service or hours at a rate. */
function LineDialog({ job, kind, onClose, onDone }: { job: JobCard; kind: "part" | "labour"; onClose: () => void; onDone: (job: JobCard) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency } = useCurrency();
  const [product, setProduct] = useState<PickedProduct | null>(null);
  const [label, setLabel] = useState("");
  const [qty, setQty] = useState<number | undefined>(1);
  const [price, setPrice] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (picked: PickedProduct) => {
    setProduct(picked);
    setPrice(picked.price);
    if (kind === "labour") setLabel(picked.name);
  };
  const ok = !!qty && qty > 0 && (kind === "part" ? !!product : !!(product || label.trim()) && price !== undefined);
  const save = async () => {
    setBusy(true);
    try {
      onDone(await addLine(job.id, { kind, productId: product?.id ?? null, label: kind === "labour" ? label.trim() || null : null, qty: qty ?? 1, unitPrice: price ?? null }));
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{kind === "part" ? tSafe("cg3Jobs.work.addPart", "Add part") : tSafe("cg3Jobs.work.addLabour", "Add labour")}</DialogTitle>
          <DialogDescription>{job.number}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <ProductPicker service={kind === "labour"} onPick={pick} placeholder={kind === "part" ? tSafe("cg3Jobs.work.searchPart", "Search a part by name or SKU") : tSafe("cg3Jobs.work.searchService", "Search a service (or type the labour below)")} />
          {product ? <p className="text-body font-medium">{product.name}</p> : null}
          {kind === "labour" ? (
            <div className="space-y-1.5">
              <Label htmlFor="line-label">{tSafe("cg3Jobs.work.labourText", "Labour")}</Label>
              <Input id="line-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={200} />
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="line-qty">{kind === "part" ? tSafe("cg3Jobs.col.units", "Units") : tSafe("cg3Jobs.col.hours", "Hours")}</Label>
              <Input id="line-qty" type="number" min="0" step="0.25" value={qty ?? ""} onChange={(event) => setQty(event.target.value === "" ? undefined : Number(event.target.value))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="line-price">{kind === "part" ? tSafe("cg3Jobs.col.price", "Price") : tSafe("cg3Jobs.work.rate", "Rate per hour")}</Label>
              <CurrencyNumberInput id="line-price" currencySymbol={currency.symbol} value={price} min={0} onValueChange={setPrice} />
            </div>
          </div>
          {error ? (
            <p className="text-small text-status-danger-ink" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={save} disabled={busy || !ok} data-testid="job-line-save">
            {tSafe("cg3Jobs.work.add", "Add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssignDialog({ job, onClose, onDone }: { job: JobCard; onClose: () => void; onDone: (job: JobCard) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [technician, setTechnician] = useState(job.technician?.id ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onDone(await assignJob(job.id, technician || null));
      onClose();
    } catch (cause) {
      toast.error(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.assign", "Assign")}</DialogTitle>
          <DialogDescription>{job.number}</DialogDescription>
        </DialogHeader>
        <StaffSelect value={technician} onChange={setTechnician} optionalLabel={tSafe("cg3Jobs.unassigned", "Unassigned")} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={save} disabled={busy}>
            {tSafe("cg3Jobs.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
