"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { EMPLOYMENT_TYPE_OPTIONS, employmentTypeLabel, useEmployeeLookups } from "@/components/hr/employees/employee-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmploymentType, JobOpeningStatus } from "@/lib/hr/hr-values";
import type { OpeningView } from "@/lib/hr/recruitment";
import { OPENING_DESCRIPTION_MAX, OPENING_TITLE_MAX } from "@/lib/hr/recruitment-rules";
import { useRecruitmentT, type Translate } from "./recruitment-ui";

const ANY = "any";

const STATUS_FALLBACK: Record<JobOpeningStatus, string> = { open: "Open", on_hold: "On hold", closed: "Closed" };

export function openingStatusLabel(tSafe: Translate, status: JobOpeningStatus): string {
  // i18n-prefix: hr.recruitment.openings.statuses.
  return tSafe(`hr.recruitment.openings.statuses.${status}`, STATUS_FALLBACK[status]);
}

interface Form {
  title: string;
  locationId: string;
  departmentId: string;
  headcount: string;
  employmentType: EmploymentType;
  description: string;
}

function formOf(opening: OpeningView | null): Form {
  return {
    title: opening?.title ?? "",
    locationId: opening?.locationId ?? ANY,
    departmentId: opening?.departmentId ?? ANY,
    headcount: String(opening?.headcount ?? 1),
    employmentType: opening?.employmentType ?? "full_time",
    description: opening?.description ?? "",
  };
}

/** A new job opening, or one changed: its title, branch, department, how many people and the kind of work. */
function OpeningDialog({ opening, open, onOpenChange, onSaved }: { opening: OpeningView | null; open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }): ReactNode {
  const tSafe = useRecruitmentT();
  const { branches, departments } = useEmployeeLookups();
  const [form, setForm] = useState<Form>(() => formOf(opening));
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("opening");

  useEffect(() => {
    if (open) {
      setForm(formOf(opening));
      requestKey.reset();
    }
  }, [open, opening, requestKey]);

  const headcount = Number(form.headcount);
  const valid = form.title.trim() && Number.isInteger(headcount) && headcount >= 1 && headcount <= 999;

  const save = async () => {
    setBusy(true);
    const body = {
      title: form.title.trim(),
      locationId: form.locationId === ANY ? null : form.locationId,
      departmentId: form.departmentId === ANY ? null : form.departmentId,
      headcount,
      employmentType: form.employmentType,
      description: form.description.trim() || null,
    };
    try {
      if (opening) await apiClient.patch(`/api/hr/recruitment/openings/${opening.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      else await apiClient.post("/api/hr/recruitment/openings", body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.recruitment.openings.saved", "Opening saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.openings.saveFailed", "The opening was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="hr-opening-form">
        <DialogHeader>
          <DialogTitle>{opening ? tSafe("hr.recruitment.openings.editTitle", "Change the opening") : tSafe("hr.recruitment.openings.newTitle", "New job opening")}</DialogTitle>
          <DialogDescription>{tSafe("hr.recruitment.openings.hint", "A post you are filling. Candidates are added to it from inside posify.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-opening-title" required>{tSafe("hr.recruitment.openings.titleLabel", "Job title")}</Label>
            <Input id="hr-opening-title" value={form.title} maxLength={OPENING_TITLE_MAX} disabled={busy} onChange={(event) => setForm({ ...form, title: event.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-opening-branch">{tSafe("hr.recruitment.openings.branch", "Branch")}</Label>
            <Select value={form.locationId} onValueChange={(value) => setForm({ ...form, locationId: value })} disabled={busy}>
              <SelectTrigger id="hr-opening-branch" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{tSafe("hr.recruitment.openings.anyBranch", "Any branch")}</SelectItem>
                {branches.map((branch) => (
                  <SelectItem key={branch.id} value={branch.id}>
                    {branch.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-opening-department">{tSafe("hr.recruitment.openings.department", "Department")}</Label>
            <Select value={form.departmentId} onValueChange={(value) => setForm({ ...form, departmentId: value })} disabled={busy}>
              <SelectTrigger id="hr-opening-department" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{tSafe("hr.recruitment.openings.noDepartment", "No department")}</SelectItem>
                {departments.map((department) => (
                  <SelectItem key={department.id} value={department.id}>
                    {department.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-opening-type">{tSafe("hr.recruitment.openings.type", "Kind of work")}</Label>
            <Select value={form.employmentType} onValueChange={(value) => setForm({ ...form, employmentType: value as EmploymentType })} disabled={busy}>
              <SelectTrigger id="hr-opening-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EMPLOYMENT_TYPE_OPTIONS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {employmentTypeLabel(tSafe, value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-opening-headcount" required>{tSafe("hr.recruitment.openings.headcount", "People needed")}</Label>
            <Input id="hr-opening-headcount" type="number" min={1} max={999} value={form.headcount} disabled={busy} onChange={(event) => setForm({ ...form, headcount: event.target.value })} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-opening-description">{tSafe("hr.recruitment.openings.description", "Description")}</Label>
            <Textarea id="hr-opening-description" rows={4} value={form.description} maxLength={OPENING_DESCRIPTION_MAX} disabled={busy} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || !valid} onClick={() => void save()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.recruitment.openings.save", "Save the opening")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The job openings: open ones first, each with its branch, how many people
 * are needed, how many are in the running and how many hired. Put on hold,
 * closed and opened again from the row; "Candidates" shows its board.
 */
export function OpeningsTab({
  openings,
  loading,
  onChanged,
  onShowCandidates,
}: {
  openings: readonly OpeningView[];
  loading: boolean;
  onChanged: () => void;
  onShowCandidates: (openingId: string) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const [editing, setEditing] = useState<OpeningView | null>(null);
  const [dialog, setDialog] = useState(false);
  const [search, setSearch] = useState("");

  const setStatus = async (opening: OpeningView, status: JobOpeningStatus) => {
    try {
      await apiClient.patch(`/api/hr/recruitment/openings/${opening.id}`, { status }, { headers: { "Idempotency-Key": `opening-status-${opening.id}-${status}-${Date.now()}` } });
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.recruitment.openings.saveFailed", "The opening was not saved")));
    }
  };

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? openings.filter((opening) => [opening.title, opening.locationName, opening.departmentName].some((value) => value?.toLowerCase().includes(query))) : [...openings];
  }, [openings, search]);

  const columns: DataTableColumn<OpeningView>[] = [
    {
      id: "title",
      header: tSafe("hr.recruitment.openings.titleLabel", "Job title"),
      hideable: false,
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{row.title}</p>
          <p className="text-muted-foreground truncate text-xs">{[row.departmentName, employmentTypeLabel(tSafe, row.employmentType)].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    { id: "branch", header: tSafe("hr.recruitment.openings.branch", "Branch"), cell: (row) => row.locationName ?? tSafe("hr.recruitment.openings.anyBranch", "Any branch") },
    {
      id: "filled",
      header: tSafe("hr.recruitment.openings.filled", "Hired / needed"),
      cell: (row) => (
        <span className="tabular-nums">
          {row.hired} / {row.headcount}
        </span>
      ),
    },
    { id: "active", header: tSafe("hr.recruitment.openings.inRunning", "In the running"), cell: (row) => <span className="tabular-nums">{row.active}</span> },
    {
      id: "status",
      header: tSafe("hr.recruitment.openings.status", "Status"),
      cell: (row) => <Badge variant={row.status === "open" ? "default" : row.status === "on_hold" ? "secondary" : "outline"}>{openingStatusLabel(tSafe, row.status)}</Badge>,
    },
  ];

  const rowActions = (row: OpeningView): DataTableAction[] => [
    { id: "candidates", label: tSafe("hr.recruitment.openings.showCandidates", "Candidates"), onClick: () => onShowCandidates(row.id) },
    {
      id: "edit",
      label: tSafe("hr.recruitment.openings.edit", "Change"),
      onClick: () => {
        setEditing(row);
        setDialog(true);
      },
    },
    ...(row.status === "open"
      ? [{ id: "hold", label: tSafe("hr.recruitment.openings.hold", "Put on hold"), onClick: () => void setStatus(row, "on_hold") }]
      : [{ id: "reopen", label: tSafe("hr.recruitment.openings.reopen", "Open again"), onClick: () => void setStatus(row, "open") }]),
    ...(row.status !== "closed" ? [{ id: "close", label: tSafe("hr.recruitment.openings.close", "Close"), onClick: () => void setStatus(row, "closed") }] : []),
  ];

  return (
    <>
      <DataTable
        data={rows}
        columns={columns}
        keyField="id"
        isLoading={loading}
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={tSafe("hr.recruitment.openings.search", "Search openings")}
        toolbarActions={[
          {
            id: "new",
            label: tSafe("hr.recruitment.openings.newTitle", "New job opening"),
            icon: <Plus className="h-4 w-4" />,
            onClick: () => {
              setEditing(null);
              setDialog(true);
            },
          },
        ]}
        rowActions={rowActions}
        onRowClick={(row) => onShowCandidates(row.id)}
        emptyMessage={tSafe("hr.recruitment.openings.empty", "No job openings yet")}
        emptyDescription={tSafe("hr.recruitment.openings.emptyHint", "Open one for each post you are filling, then add candidates to it.")}
      />
      <OpeningDialog opening={editing} open={dialog} onOpenChange={setDialog} onSaved={onChanged} />
    </>
  );
}
