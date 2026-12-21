"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { CheckCheck } from "@/components/icons/i/check-check";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ApproveResult, TimesheetList, TimesheetRow } from "@/lib/hr/timesheets";
import { ApprovalBadge, useAttendanceText } from "./attendance-ui";
import { EmployeeTimesheetView, timesheetPresets } from "./employee-timesheet";

const ALL = "all";

/**
 * HR → Attendance → Timesheets (§4.4, P16): everyone's hours in a period (the
 * current pay period first), by branch and a name or number: worked,
 * overtime, present, absent, late, leave, what needs a look and how far it is
 * approved. A row opens that person's days to correct and approve; "Approve
 * all" approves every closed, confirmed entry shown. The file is one row per
 * entry, for the accountant or a payroll app (D2).
 */
export function TimesheetsTab({ permissions }: HrContentProps): ReactNode {
  const text = useAttendanceText();
  const { tSafe } = text;
  const canManage = hasPermission(permissions, "hr.manage_attendance");
  const approveKey = useRequestKey("hr-timesheets-approve");
  const [list, setList] = useState<TimesheetList | null>(null);
  const [range, setRange] = useState<DayRange | null>(null);
  const [branch, setBranch] = useState(ALL);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [opened, setOpened] = useState<TimesheetRow | null>(null);

  const load = useCallback(
    async (next: DayRange | null) => {
      setLoading(true);
      try {
        const result = await apiClient.get<TimesheetList>("/api/hr/timesheets", {
          query: { from: next?.from, to: next?.to, locationId: branch === ALL ? undefined : branch, search: query || undefined },
        });
        setList(result);
        setRange({ from: result.from, to: result.to });
        setError(null);
      } catch (failure) {
        setError(describeApiError(failure, tSafe("hr.timesheets.loadFailed", "The timesheet could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [branch, query, tSafe],
  );

  useEffect(() => {
    void load(range);
    // A new branch or search keeps the period.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const downloadParams = useMemo(
    () => (range ? { from: range.from, to: range.to, ...(branch !== ALL ? { locationId: branch } : {}), ...(query ? { search: query } : {}) } : ({} as Record<string, string>)),
    [branch, query, range],
  );
  const { busy: downloading, download } = useReportDownload("/api/hr/timesheets/export", downloadParams);
  const presets = useMemo(() => (list ? timesheetPresets(list, tSafe) : []), [list, tSafe]);

  if (!list || !range) {
    return error ? (
      <p className="text-muted-foreground rounded-md border p-6 text-sm">{error}</p>
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const sum = (pick: (row: TimesheetRow) => number) => list.rows.reduce((total, row) => total + pick(row), 0);
  const toApprove = sum((row) => row.totals.unapproved);

  const approveAll = async () => {
    setApproving(true);
    try {
      const result = await apiClient.post<ApproveResult>(
        "/api/hr/timesheets/approve",
        {
          from: list.from,
          to: list.to,
          ...(branch !== ALL ? { locationId: branch } : {}),
          ...(query ? { employeeIds: list.rows.map((row) => row.employeeId) } : {}),
        },
        { headers: { "Idempotency-Key": approveKey.current() } },
      );
      approveKey.settle();
      approveKey.reset();
      toast.success(
        tSafe("hr.timesheets.approvedPeople", "{count, plural, one {# entry approved} other {# entries approved}} for {people, plural, one {# person} other {# people}}", {
          count: result.approved,
          people: result.people,
        }),
      );
      for (const skipped of result.skipped) toast.warning(text.skipped(skipped));
      void load(range);
    } catch (failure) {
      approveKey.settle(failure);
      toast.error(describeApiError(failure, tSafe("hr.timesheets.approveFailed", "The hours were not approved")));
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="hr-timesheets">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, range)?.id}
            value={range}
            today={list.today}
            onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
            onApplyRange={(next) => void load(next)}
            triggerClassName={PERIOD_FIELD_TRIGGER}
            showDays
          />
        </div>
        {list.branches.length > 1 ? (
          <div className="w-full sm:w-52">
            <NativeSelect aria-label={tSafe("hr.timesheets.branch", "Branch")} value={branch} onChange={(event) => setBranch(event.target.value)}>
              <option value={ALL}>{tSafe("hr.timesheets.allBranches", "All branches")}</option>
              {list.branches.map((entry) => (
                <option key={entry._id} value={entry._id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <div className="relative w-full sm:w-56">
          <Search className="text-muted-foreground pointer-events-none absolute start-2.5 top-2.5 h-4 w-4" />
          <Input className="ps-8" value={search} placeholder={tSafe("hr.timesheets.search", "Name or number")} onChange={(event) => setSearch(event.target.value)} />
        </div>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
        <div className="ms-auto flex flex-wrap gap-2">
          {canManage && toApprove > 0 ? (
            <Button type="button" disabled={approving} onClick={() => void approveAll()} data-testid="hr-timesheets-approve-all">
              {approving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCheck className="me-1.5 h-4 w-4" />}
              {tSafe("hr.timesheets.approveAll", "Approve all ({count})", { count: toApprove })}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" disabled={downloading !== null || list.rows.length === 0}>
                {downloading ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Download className="me-1.5 h-4 w-4" />}
                {tSafe("hr.timesheets.download", "Download")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void download("csv")}>
                <FileText className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadCsv", "CSV")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void download("pdf")}>
                <FileText className="me-2 h-4 w-4" />
                {tSafe("accounting.statements.downloadPdf", "PDF")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("hr.timesheets.columns.people", "People")} value={String(list.rows.length)} />
        <StatStripCell label={tSafe("hr.timesheets.columns.hours", "Hours")} value={text.hours(sum((row) => row.totals.workedMinutes))} />
        {list.overtimeOn ? <StatStripCell label={tSafe("hr.timesheets.columns.overtime", "Overtime")} value={text.hours(sum((row) => row.totals.overtimeMinutes))} /> : null}
        <StatStripCell label={tSafe("hr.timesheets.columns.absent", "Absent")} value={String(sum((row) => row.totals.absentDays))} />
        <StatStripCell label={tSafe("hr.timesheets.columns.missingOut", "Clock out missing")} value={String(sum((row) => row.totals.missingOut))} tone={sum((row) => row.totals.missingOut) > 0 ? "rose" : undefined} />
        <StatStripCell label={tSafe("hr.timesheets.columns.toApprove", "To approve")} value={String(toApprove)} />
      </StatStrip>

      {list.rows.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.timesheets.empty", "Nobody here in this period.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.timesheets.columns.employee", "Employee")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.timesheets.columns.hours", "Hours")}</TableHead>
              {list.overtimeOn ? <TableHead className="text-right">{tSafe("hr.timesheets.columns.overtime", "Overtime")}</TableHead> : null}
              <TableHead className="hidden text-right sm:table-cell">{tSafe("hr.timesheets.columns.present", "Present")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.timesheets.columns.absent", "Absent")}</TableHead>
              <TableHead className="hidden text-right md:table-cell">{tSafe("hr.timesheets.columns.late", "Late")}</TableHead>
              <TableHead className="hidden text-right lg:table-cell">{tSafe("hr.timesheets.columns.leave", "On leave")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.timesheets.columns.lookAt", "Worth a look")}</TableHead>
              <TableHead>{tSafe("hr.timesheets.columns.approval", "Approval")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.map((row) => (
              <TableRow key={row.employeeId} className="cursor-pointer" onClick={() => setOpened(row)} data-testid="hr-timesheet-row">
                <TableCell>
                  <div className="font-medium">{row.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {row.code}
                    {row.jobTitle ? ` · ${row.jobTitle}` : ""}
                    {list.branches.length > 1 && row.homeLocationName ? ` · ${row.homeLocationName}` : ""}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{text.hours(row.totals.workedMinutes)}</TableCell>
                {list.overtimeOn ? <TableCell className="text-right tabular-nums">{row.totals.overtimeMinutes > 0 ? text.hours(row.totals.overtimeMinutes) : "—"}</TableCell> : null}
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{row.totals.presentDays}</TableCell>
                <TableCell className="text-right tabular-nums">{row.totals.absentDays}</TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">{row.totals.lateDays}</TableCell>
                <TableCell className="hidden text-right tabular-nums lg:table-cell">{row.totals.leaveDays}</TableCell>
                <TableCell className="hidden md:table-cell">
                  {row.warnings > 0 ? (
                    <span className="flex items-center gap-1 text-sm text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {[
                        row.totals.missingOut > 0 ? tSafe("hr.timesheets.missingCount", "{count} clock out missing", { count: row.totals.missingOut }) : null,
                        row.totals.unconfirmed > 0 ? tSafe("hr.timesheets.unconfirmedCount", "{count} offline", { count: row.totals.unconfirmed }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || tSafe("hr.timesheets.warningCount", "{count, plural, one {# thing} other {# things}}", { count: row.warnings })}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <ApprovalBadge state={row.approval} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      <Dialog open={opened !== null} onOpenChange={(open) => !open && setOpened(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl" data-testid="hr-timesheet-dialog">
          <DialogHeader>
            <DialogTitle>{opened?.name ?? ""}</DialogTitle>
            <DialogDescription>{opened ? [opened.code, opened.jobTitle, opened.departmentName].filter(Boolean).join(" · ") : ""}</DialogDescription>
          </DialogHeader>
          {opened ? <EmployeeTimesheetView employeeId={opened.employeeId} permissions={permissions} initialRange={range} onChanged={() => void load(range)} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
