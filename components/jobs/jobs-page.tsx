"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { MapPin } from "@/components/icons/i/map-pin";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Wrench } from "@/components/icons/i/wrench";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { KanbanBoard, type KanbanCardData, type KanbanColumn } from "@/components/patterns/kanban-board";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getJob, listJobs, moveJob, type JobCard, type JobCounts, type JobListItem, type Priority } from "./jobs-client";
import { StaffSelect } from "./job-pickers";
import { AnswerDialog } from "./job-modals";
import { LANE_ALLOWED_FROM, slaLook } from "./job-ui";
import { formatDay, num, relativeTime } from "./jobs-format";
import { BOARD_LANES, JOB_STAGES, JOB_STAGE_WORDS, type JobStageKey } from "./states";
import { PageShell } from "@/components/common/page-shell";

type Tab = "open" | "ready" | "field" | "closed";
type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; items: JobListItem[]; counts: JobCounts };

/**
 * SV14 Jobs (`/jobs`), archetype A1 with K15 `KanbanBoard`: every repair and service job, moved stage by stage. A board for the
 * workshop (Open, Ready to collect and Field show it by default; Closed is a table only) and a table for finding. The header
 * line counts what is open, overdue and ready to collect. Drops obey the plain moves (out of Awaiting approval only the
 * customer's answer moves a job; Collected is never a drop target); a refusal snaps the card back and the toast says why.
 * Needs `jobs.view`; moving `jobs.update`; recording an answer `jobs.quote`; the screen's own gates are the server's too.
 */
export function JobsPage({ canCreate, canMove, canQuote }: { canCreate: boolean; canMove: boolean; canQuote: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const [tab, setTab] = useState<Tab>("open");
  const [view, setView] = useState<"board" | "table">("board");
  const [search, setSearch] = useState("");
  const [technician, setTechnician] = useState("");
  const [priority, setPriority] = useState<Priority | "">("");
  const [due, setDue] = useState<"" | "overdue" | "today" | "week">("");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [readyAsk, setReadyAsk] = useState<{ job: JobListItem; resolve: (answer: { ok: boolean; tell: boolean }) => void } | null>(null);
  const [tell, setTell] = useState(true);
  const [answering, setAnswering] = useState<JobCard | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => setDebounced(search), 250);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search]);

  const reload = useCallback(() => {
    setLoad((current) => (current.state === "ready" ? current : { state: "loading" }));
    listJobs({ tab, ...(debounced.trim() ? { search: debounced.trim() } : {}), ...(technician ? { technicianId: technician } : {}), ...(priority ? { priority } : {}), ...(due ? { due } : {}) })
      .then((page) => setLoad({ state: "ready", items: page.items, counts: page.counts }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, tSafe("cg3Jobs.loadFailed", "Could not load this")) }));
  }, [tab, debounced, technician, priority, due, tSafe]);
  useEffect(reload, [reload]);

  const items = load.state === "ready" ? load.items : [];
  const counts = load.state === "ready" ? load.counts : null;
  const filtered = !!(debounced.trim() || technician || priority || due);
  const asTable = view === "table" || tab === "closed";

  const columns: KanbanColumn[] = useMemo(
    () =>
      BOARD_LANES.map((lane) => {
        const inLane = items.filter((job) => job.stage === lane);
        const total = inLane.reduce((sum, job) => sum + num(job.quoteTotal), 0);
        return { id: lane, title: tSafe(JOB_STAGES[lane].labelKey, JOB_STAGE_WORDS[lane]), family: JOB_STAGES[lane].family, count: inLane.length, ...(total > 0 ? { total: fp(total) } : {}), allowedFrom: LANE_ALLOWED_FROM[lane] ?? [] };
      }),
    [items, fp, tSafe],
  );
  const cards: KanbanCardData[] = useMemo(
    () =>
      items
        .filter((job) => (BOARD_LANES as string[]).includes(job.stage))
        .map((job) => {
          const sla = slaLook(job.sla, tSafe);
          return {
            id: job.id,
            columnId: job.stage,
            reference: job.number,
            title: job.title,
            meta: job.customer.name,
            ...(job.technician ? { assignee: { name: job.technician.name } } : {}),
            amount: num(job.quoteTotal) > 0 ? fp(num(job.quoteTotal)) : undefined,
            ...(sla ? { due: sla } : {}),
            tags: [job.priority === "urgent" ? tSafe("cg3Jobs.priority.urgent", "Urgent") : job.priority === "high" ? tSafe("cg3Jobs.priority.high", "High") : "", job.isField ? tSafe("cg3Jobs.tag.field", "Field") : ""].filter(Boolean),
            ...(job.partsTotal > 0 ? { progress: tSafe("cg3Jobs.parts", "Parts {n} of {total}", { n: job.partsReady, total: job.partsTotal }) } : {}),
          } satisfies KanbanCardData;
        }),
    [items, fp, tSafe],
  );

  const onMove = async (cardId: string, to: string) => {
    const job = items.find((row) => row.id === cardId);
    if (!job) return;
    if (job.stage === "awaiting_approval") {
      toast.error(tSafe("cg3Jobs.needsAnswer", "Needs the customer's answer"));
      throw new Error("needs answer");
    }
    let tellCustomer = true;
    if (to === "ready") {
      const answer = await new Promise<{ ok: boolean; tell: boolean }>((resolve) => setReadyAsk({ job, resolve }));
      if (!answer.ok) throw new Error("cancelled");
      tellCustomer = answer.tell;
    }
    try {
      await moveJob(cardId, { to: to as JobStageKey, skipQuote: (job.stage === "received" || job.stage === "diagnosing") && to === "in_progress", tellCustomer });
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Jobs.moveFailed", "Could not move this job")));
      throw error;
    }
  };

  const recordAnswer = async (jobId: string) => {
    try {
      setAnswering(await getJob(jobId));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Jobs.loadFailed", "Could not load this")));
    }
  };

  const clearFilters = () => {
    setSearch("");
    setTechnician("");
    setPriority("");
    setDue("");
  };

  const headerLine =
    counts &&
    (
      <span>
        {tSafe("cg3Jobs.line.open", "{n} open", { n: counts.open })}
        {" · "}
        <span className={counts.overdue > 0 ? "inline-flex items-center gap-1 text-status-danger-ink" : undefined}>
          {counts.overdue > 0 ? <CircleAlert className="size-3.5" aria-hidden /> : null}
          {tSafe("cg3Jobs.line.overdue", "{n} overdue", { n: counts.overdue })}
        </span>
        {" · "}
        {tSafe("cg3Jobs.line.ready", "{n} ready to collect", { n: counts.ready })}
      </span>
    );

  const noJobs = load.state === "ready" && !filtered && counts !== null && counts.all === 0;

  return (
    <PageShell data-testid="jobs-page">
      <PageHeader
        title={`${tSafe("cg3Jobs.title", "Jobs")}${counts ? ` ${counts.all}` : ""}`}
        description={headerLine || undefined}
        primary={
          canCreate ? (
            <Button asChild data-testid="jobs-new">
              <Link href="/jobs/new">
                <Plus className="me-1.5 size-4" aria-hidden />
                {tSafe("cg3Jobs.new", "New job")}
              </Link>
            </Button>
          ) : undefined
        }
      />

      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="open" count={counts?.open}>
            {tSafe("cg3Jobs.tabs.open", "Open")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="ready" count={counts?.ready}>
            {tSafe("cg3Jobs.tabs.ready", "Ready to collect")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="field" count={counts?.field}>
            {tSafe("cg3Jobs.tabs.field", "Field")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="closed" count={counts?.closed}>
            {tSafe("cg3Jobs.tabs.closed", "Closed")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>

      <FiltersBar onClear={filtered ? clearFilters : undefined}>
        <SearchField label={tSafe("cg3Jobs.search", "Search jobs, customers, serials")} value={search} onChange={setSearch} />
        <StaffSelect value={technician} onChange={setTechnician} optionalLabel={tSafe("cg3Jobs.filter.technician", "Technician")} />
        <NativeSelect value={priority} onChange={(event) => setPriority(event.target.value as Priority | "")} aria-label={tSafe("cg3Jobs.filter.priority", "Priority")}>
          <option value="">{tSafe("cg3Jobs.filter.priority", "Priority")}</option>
          <option value="urgent">{tSafe("cg3Jobs.priority.urgent", "Urgent")}</option>
          <option value="high">{tSafe("cg3Jobs.priority.high", "High")}</option>
          <option value="normal">{tSafe("cg3Jobs.priority.normal", "Normal")}</option>
        </NativeSelect>
        <NativeSelect value={due} onChange={(event) => setDue(event.target.value as typeof due)} aria-label={tSafe("cg3Jobs.filter.due", "Due")}>
          <option value="">{tSafe("cg3Jobs.filter.due", "Due")}</option>
          <option value="overdue">{tSafe("cg3Jobs.filter.overdue", "Overdue")}</option>
          <option value="today">{tSafe("cg3Jobs.filter.today", "Today")}</option>
          <option value="week">{tSafe("cg3Jobs.filter.week", "This week")}</option>
        </NativeSelect>
        {tab !== "closed" ? (
          <div role="group" aria-label={tSafe("cg3Jobs.view", "View")} className="ms-auto inline-flex rounded-field border border-border p-0.5">
            {(["board", "table"] as const).map((mode) => (
              <button key={mode} type="button" aria-pressed={view === mode} onClick={() => setView(mode)} className={`rounded-sm px-3 py-1 text-small ${view === mode ? "bg-muted font-medium" : "text-ink-2"}`}>
                {mode === "board" ? tSafe("cg3Jobs.board", "Board") : tSafe("cg3Jobs.table", "Table")}
              </button>
            ))}
          </div>
        ) : null}
      </FiltersBar>

      {load.state === "error" ? (
        <EmptyState kind="error" title={tSafe("cg3Jobs.errorTitle", "Could not load this")} description={load.message} onRetry={reload} retryLabel={tSafe("cg3Jobs.retry", "Try again")} />
      ) : load.state === "loading" ? (
        <div className="space-y-2" aria-busy="true" data-testid="jobs-loading">
          {[0, 1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-11 w-full" />
          ))}
        </div>
      ) : noJobs ? (
        <EmptyState
          kind="empty"
          icon={<Wrench />}
          title={tSafe("cg3Jobs.empty.title", "No jobs yet")}
          description={tSafe("cg3Jobs.empty.help", "Take in a repair or a service job and follow it to collection.")}
          primary={canCreate ? <Button asChild><Link href="/jobs/new">{tSafe("cg3Jobs.new", "New job")}</Link></Button> : undefined}
        />
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Search />} title={tSafe("cg3Jobs.noMatch", "No jobs match these filters")} primary={<Button variant="outline" onClick={clearFilters}>{tSafe("cg3Jobs.clearFilters", "Clear filters")}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<Wrench />} title={tSafe("cg3Jobs.nothingHere", "Nothing here")} />
        )
      ) : asTable ? (
        <TableFrame tableClassName="min-w-[960px]">
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("cg3Jobs.col.job", "Job")}</TableHead>
              <TableHead>{tSafe("cg3Jobs.col.customer", "Customer")}</TableHead>
              <TableHead>{tSafe("cg3Jobs.col.technician", "Technician")}</TableHead>
              <TableHead>{tSafe("cg3Jobs.col.stage", "Stage")}</TableHead>
              <TableHead>{tSafe("cg3Jobs.col.due", "Due")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Jobs.col.quote", "Quote")}</TableHead>
              <TableHead className="text-end">{tSafe("cg3Jobs.col.balance", "Balance")}</TableHead>
              <TableHead>{tSafe("cg3Jobs.col.updated", "Updated")}</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((job) => {
              const sla = slaLook(job.sla, tSafe);
              return (
                <TableRow key={job.id} className="cursor-pointer" onClick={() => router.push(`/jobs/${job.id}`)} data-testid="job-row">
                  <TableCell>
                    <span className="block font-mono text-small">{job.number}</span>
                    <span className="block max-w-[260px] truncate text-body">{job.title}</span>
                  </TableCell>
                  <TableCell>{job.customer.name}</TableCell>
                  <TableCell className="text-ink-2">{job.technician?.name ?? "–"}</TableCell>
                  <TableCell>
                    <StatusMark entry={JOB_STAGES[job.stage]} look="cell" label={tSafe(JOB_STAGES[job.stage].labelKey, JOB_STAGE_WORDS[job.stage])} />
                  </TableCell>
                  <TableCell className="text-small">
                    {formatDay(job.dueAt, locale)}
                    {sla ? <span className={sla.family === "danger" ? "ms-2 text-status-danger-ink" : sla.family === "warning" ? "ms-2 text-status-warning-ink" : "ms-2 text-ink-2"}>{sla.label}</span> : null}
                    {job.isField ? <MapPin className="ms-2 inline size-3.5 text-ink-2" aria-label={tSafe("cg3Jobs.tag.field", "Field")} /> : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(job.quoteTotal))}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(num(job.balance))}</TableCell>
                  <TableCell className="text-small text-ink-2">{relativeTime(job.updatedAt, locale)}</TableCell>
                  <TableCell onClick={(event) => event.stopPropagation()}>
                    {canQuote && job.stage === "awaiting_approval" ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={tSafe("cg3Jobs.rowActions", "Actions for {ref}", { ref: job.number })}>
                            <MoreHorizontal className="size-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => void recordAnswer(job.id)}>{tSafe("cg3Jobs.recordAnswer", "Record answer")}</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      ) : (
        <KanbanBoard
          columns={columns}
          cards={cards}
          readOnly={!canMove}
          noun={tSafe("cg3Jobs.noun", "jobs")}
          onMove={onMove}
          onOpen={(card) => router.push(`/jobs/${card.id}`)}
        />
      )}

      <Dialog open={readyAsk !== null} onOpenChange={(open) => { if (!open && readyAsk) { readyAsk.resolve({ ok: false, tell }); setReadyAsk(null); } }}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{tSafe("cg3Jobs.markReady", "Mark {ref} ready?", { ref: readyAsk?.job.number ?? "" })}</DialogTitle>
            <DialogDescription>{readyAsk?.job.title}</DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-2 text-body">
            <Checkbox checked={tell} onCheckedChange={(checked) => setTell(checked === true)} />
            {tSafe("cg3Jobs.tellCustomer", "Tell the customer")}
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => { readyAsk?.resolve({ ok: false, tell }); setReadyAsk(null); }}>
              {tSafe("cg3Jobs.cancel", "Cancel")}
            </Button>
            <Button onClick={() => { readyAsk?.resolve({ ok: true, tell }); setReadyAsk(null); }} data-testid="jobs-ready-confirm">
              {tSafe("cg3Jobs.markReadyYes", "Mark ready")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {answering ? <AnswerDialog job={answering} open onClose={() => setAnswering(null)} onDone={() => { setAnswering(null); reload(); }} /> : null}
    </PageShell>
  );
}
