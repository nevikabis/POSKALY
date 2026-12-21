"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Briefcase } from "@/components/icons/i/briefcase";
import { KanbanSquare } from "@/components/icons/i/kanban-square";
import { Plus } from "@/components/icons/i/plus";
import { Users } from "@/components/icons/i/users";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { HrTabs } from "@/components/hr/hr-tabs";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn, type DataTableTab } from "@/components/ui/data-table";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CandidateView } from "@/lib/hr/recruitment";
import { stageRole, type CandidateStatus } from "@/lib/hr/recruitment-rules";
import { RejectDialog } from "./candidate-actions";
import { CandidateFormDialog } from "./candidate-form-dialog";
import { CandidateSheet } from "./candidate-sheet";
import { OpeningsTab } from "./openings-tab";
import { PipelineBoard } from "./pipeline-board";
import { CandidateStatusBadge, stageLabel, statusLabel, useRecruitmentData, useRecruitmentT } from "./recruitment-ui";

const ALL = "all";

/**
 * HR → Recruitment (docs/HRM2_PLAN.md §4.15, E4, Q23): the pipeline board,
 * every candidate in a list, and the job openings. Candidates are typed in
 * here; there is no public application page. A candidate opens in a panel
 * with their details, CV, history and what can be done next.
 */
export function RecruitmentContent({ permissions, features = [] }: HrContentProps): ReactNode {
  const tSafe = useRecruitmentT();
  const { meta, openings, candidates, loading, reload } = useRecruitmentData();
  const stages = meta?.stages ?? [];
  const canHire = hasPermission(permissions, "hr.manage_employees");

  // Remounts the tabs on the board when an opening asks to show its candidates.
  const [jump, setJump] = useState(0);
  const [edits, setEdits] = useState(0);
  const [openingId, setOpeningId] = useState(ALL);
  const [runningOnly, setRunningOnly] = useState(false);
  const [open, setOpen] = useState<{ id: string; action: "hire" | null } | null>(null);
  const [form, setForm] = useState<{ candidate: CandidateView | null } | null>(null);
  const [rejecting, setRejecting] = useState<CandidateView | null>(null);
  const [listStatus, setListStatus] = useState<CandidateStatus | "all">("all");
  const [search, setSearch] = useState("");

  const forOpening = useMemo(() => (openingId === ALL ? candidates : candidates.filter((candidate) => candidate.openingId === openingId)), [candidates, openingId]);
  const onBoard = runningOnly ? forOpening.filter((candidate) => candidate.status === "active") : forOpening;

  const stats = useMemo(
    () => ({
      openJobs: openings.filter((opening) => opening.status === "open").length,
      running: candidates.filter((candidate) => candidate.status === "active").length,
      interviews: candidates.reduce((sum, candidate) => sum + candidate.interviews, 0),
      hired: candidates.filter((candidate) => candidate.status === "hired").length,
    }),
    [candidates, openings],
  );

  const drop = async (candidate: CandidateView, stage: string) => {
    const role = stageRole(stage);
    if (role === "hired") return setOpen({ id: candidate.id, action: "hire" });
    if (role === "rejected") return setRejecting(candidate);
    try {
      await apiClient.post(`/api/hr/recruitment/candidates/${candidate.id}/move`, { stage, version: candidate.version }, { headers: { "Idempotency-Key": `candidate-move-${candidate.id}-${candidate.version}` } });
      await reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.recruitment.board.moveFailed", "The candidate was not moved")));
      await reload();
    }
  };

  const listTabs: DataTableTab[] = (["all", "active", "hired", "rejected"] as const).map((status) => ({
    id: status,
    label: status === "all" ? tSafe("hr.recruitment.list.all", "All") : statusLabel(tSafe, status),
    count: status === "all" ? forOpening.length : forOpening.filter((candidate) => candidate.status === status).length,
  }));
  const listed = useMemo(() => {
    const query = search.trim().toLowerCase();
    return forOpening
      .filter((candidate) => listStatus === "all" || candidate.status === listStatus)
      .filter((candidate) => !query || [candidate.name, candidate.phone, candidate.email, candidate.source, candidate.openingTitle].some((value) => value?.toLowerCase().includes(query)));
  }, [forOpening, listStatus, search]);

  const columns: DataTableColumn<CandidateView>[] = [
    {
      id: "name",
      header: tSafe("common.name", "Name"),
      hideable: false,
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{row.name}</p>
          <p className="text-muted-foreground truncate text-xs">{[row.phone, row.email].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    { id: "opening", header: tSafe("hr.recruitment.candidate.opening", "Job opening"), cell: (row) => row.openingTitle ?? "—" },
    {
      id: "stage",
      header: tSafe("hr.recruitment.candidate.stage", "Stage"),
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{stageLabel(tSafe, row.stage)}</span>
          <CandidateStatusBadge candidate={row} />
        </div>
      ),
    },
    { id: "source", header: tSafe("hr.recruitment.candidate.source", "Source"), cell: (row) => row.source ?? "—", defaultHidden: true },
    { id: "score", header: tSafe("hr.recruitment.list.score", "Interview score"), cell: (row) => (row.score === null ? "—" : <span className="tabular-nums">{row.score}</span>) },
    { id: "rating", header: tSafe("hr.recruitment.candidate.rating", "Rating"), cell: (row) => (row.rating ? "★".repeat(row.rating) : "—") },
  ];

  const openingFilter = (
    <div className="flex flex-wrap items-end gap-4">
      <div className="space-y-1.5">
        <Label htmlFor="hr-recruitment-opening">{tSafe("hr.recruitment.candidate.opening", "Job opening")}</Label>
        <Select value={openingId} onValueChange={setOpeningId}>
          <SelectTrigger id="hr-recruitment-opening" className="w-64 max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{tSafe("hr.recruitment.board.allOpenings", "All openings")}</SelectItem>
            {openings.map((opening) => (
              <SelectItem key={opening.id} value={opening.id}>
                {opening.title}
                {opening.locationName ? ` · ${opening.locationName}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button type="button" onClick={() => setForm({ candidate: null })} data-testid="hr-add-candidate">
        <Plus className="me-2 h-4 w-4" />
        {tSafe("hr.recruitment.candidate.add", "Add candidate")}
      </Button>
    </div>
  );

  return (
    <div className="space-y-4" data-testid="hr-recruitment">
      <StatStrip>
        <StatStripCell label={tSafe("hr.recruitment.stats.openJobs", "Open jobs")} value={stats.openJobs} />
        <StatStripCell label={tSafe("hr.recruitment.stats.running", "In the running")} value={stats.running} />
        <StatStripCell label={tSafe("hr.recruitment.stats.interviews", "Interviews held")} value={stats.interviews} />
        <StatStripCell label={tSafe("hr.recruitment.stats.hired", "Hired")} value={stats.hired} tone="sky" />
      </StatStrip>
      <HrTabs
        key={jump}
        initialTab={jump > 0 ? "board" : undefined}
        testId="hr-recruitment-tabs"
        tabs={[
          {
            key: "board",
            label: tSafe("hr.recruitment.tabs.board", "Pipeline"),
            icon: KanbanSquare,
            content: (
              <div className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  {openingFilter}
                  <div className="flex items-center gap-2">
                    <Switch id="hr-recruitment-running" checked={runningOnly} onCheckedChange={setRunningOnly} />
                    <Label htmlFor="hr-recruitment-running">{tSafe("hr.recruitment.board.runningOnly", "Only those in the running")}</Label>
                  </div>
                </div>
                <PipelineBoard stages={stages} candidates={onBoard} canHire={canHire} onOpen={(candidate) => setOpen({ id: candidate.id, action: null })} onDrop={(candidate, stage) => void drop(candidate, stage)} />
              </div>
            ),
          },
          {
            key: "candidates",
            label: tSafe("hr.recruitment.tabs.candidates", "Candidates"),
            icon: Users,
            content: (
              <div className="space-y-4">
                {openingFilter}
                <DataTable
                  data={listed}
                  columns={columns}
                  keyField="id"
                  isLoading={loading}
                  tabs={listTabs}
                  activeTab={listStatus}
                  onTabChange={(id) => setListStatus(id as CandidateStatus | "all")}
                  searchable
                  searchValue={search}
                  onSearchChange={setSearch}
                  searchPlaceholder={tSafe("hr.recruitment.list.search", "Search by name, phone, email or source")}
                  columnsKey="hr-recruitment-candidates"
                  onRowClick={(row) => setOpen({ id: row.id, action: null })}
                  emptyMessage={tSafe("hr.recruitment.list.empty", "No candidates")}
                />
              </div>
            ),
          },
          {
            key: "openings",
            label: tSafe("hr.recruitment.tabs.openings", "Openings"),
            icon: Briefcase,
            content: (
              <OpeningsTab
                openings={openings}
                loading={loading}
                onChanged={() => void reload()}
                onShowCandidates={(id) => {
                  setOpeningId(id);
                  setJump((n) => n + 1);
                }}
              />
            ),
          },
        ]}
      />
      <CandidateSheet
        candidateId={open?.id ?? null}
        initialAction={open?.action ?? null}
        onOpenChange={(next) => (next ? null : setOpen(null))}
        stages={stages}
        forms={meta?.forms ?? []}
        permissions={permissions}
        features={features}
        onChanged={() => void reload()}
        onEdit={(candidate) => setForm({ candidate })}
        refresh={edits}
      />
      <CandidateFormDialog
        open={form !== null}
        onOpenChange={(next) => (next ? null : setForm(null))}
        candidate={form?.candidate ?? null}
        openings={openings}
        stages={stages}
        defaultOpeningId={openingId === ALL ? null : openingId}
        onSaved={() => {
          setEdits((n) => n + 1);
          void reload();
        }}
      />
      <RejectDialog candidate={rejecting} onOpenChange={() => setRejecting(null)} onDone={() => void reload()} />
    </div>
  );
}
