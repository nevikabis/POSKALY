"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { Button } from "@/components/ui/button";
import { HrHeaderActions } from "@/components/hr/hr-page-shell";
import { DataTable, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import type { LeaveRequestView } from "@/lib/hr/leave-requests";
import { LeaveDecisionDialog } from "./leave-decision-dialog";
import { LeaveRequestDialog } from "./leave-request-dialog";
import { ColourDot, LeaveStatusBadge, useLeaveText, type LeaveSetup } from "./leave-ui";

const PAGE_SIZE = 20;

/**
 * HR → Leave → Requests: every request the viewer may see, newest leave
 * first, by status, leave type, branch, the days it covers (the shared
 * period picker) and a name or number. A row opens the request to approve,
 * refuse or cancel; "Enter leave" adds one for someone (§6.3 W1-C item 3).
 */
export function LeaveRequestsTab({ setup, canManage, onChanged }: { setup: LeaveSetup; canManage: boolean; onChanged?: () => void }) {
  const text = useLeaveText();
  const { tSafe, locale } = text;
  const [rows, setRows] = useState<LeaveRequestView[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("pending");
  const [filters, setFilters] = useState<Record<string, string>>({ type: "all", location: "all", date: "all" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [opened, setOpened] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [now] = useState(() => new Date());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiClient.get<{ requests: LeaveRequestView[] }>("/api/hr/leave/requests", {
        query: {
          status: status === "all" ? undefined : status,
          type: filters.type === "all" ? undefined : filters.type,
          location: filters.location === "all" ? undefined : filters.location,
          date: filters.date === "all" ? undefined : filters.date,
          search: search.trim() || undefined,
        },
      });
      setRows(data.requests);
      setPage(1);
    } catch (error) {
      toast.error(text.error(error));
    } finally {
      setLoading(false);
    }
  }, [filters, search, status, text]);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = () => {
    void load();
    onChanged?.();
  };

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, now), [locale, now, tSafe]);
  const filterDefs = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("hr.leave.list.days", "Days"), type: "date", inline: true, date: { locale, ...datePicker } },
      {
        id: "type",
        label: tSafe("hr.leave.request.type", "Leave type"),
        type: "select",
        options: [{ value: "all", label: tSafe("hr.leave.list.allTypes", "All leave types") }, ...setup.types.map((type) => ({ value: type.id, label: type.name }))],
      },
      ...(setup.branches.length > 1
        ? [
            {
              id: "location",
              label: tSafe("hr.leave.list.branch", "Branch"),
              type: "select" as const,
              options: [{ value: "all", label: tSafe("hr.leave.list.allBranches", "All branches") }, ...setup.branches.map((branch) => ({ value: branch.id, label: branch.name }))],
            },
          ]
        : []),
    ],
    [datePicker, locale, setup.branches, setup.types, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "pending", label: text.status("pending") },
      { id: "approved", label: text.status("approved") },
      { id: "rejected", label: text.status("rejected") },
      { id: "cancelled", label: text.status("cancelled") },
      { id: "all", label: tSafe("hr.leave.list.all", "All") },
    ],
    [tSafe, text],
  );

  const columns = useMemo<DataTableColumn<LeaveRequestView>[]>(
    () => [
      {
        id: "employee",
        header: tSafe("hr.leave.request.employee", "Employee"),
        cell: (row) => (
          <div>
            <div className="font-medium">{row.employeeName}</div>
            <div className="text-xs text-muted-foreground">
              {row.employeeCode}
              {row.locationName ? ` · ${row.locationName}` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "type",
        header: tSafe("hr.leave.request.type", "Leave type"),
        cell: (row) => (
          <span className="flex items-center gap-2">
            <ColourDot colour={row.colour} />
            {row.leaveTypeName}
          </span>
        ),
        className: "hidden sm:table-cell",
        headerClassName: "hidden sm:table-cell",
      },
      { id: "when", header: tSafe("hr.leave.decision.when", "When"), cell: (row) => <span className="whitespace-nowrap">{text.range(row.fromDay, row.toDay)}</span> },
      {
        id: "days",
        header: tSafe("hr.leave.list.days", "Days"),
        cell: (row) => <span className="tabular-nums">{row.days}</span>,
        className: "text-right",
        headerClassName: "text-right",
      },
      {
        id: "status",
        header: tSafe("hr.leave.decision.status", "Status"),
        cell: (row) => (
          <div className="flex flex-col gap-0.5">
            <LeaveStatusBadge status={row.status} />
            {/* HRM2 (§4.3): the step a request in its chain waits at. */}
            {row.status === "pending" && row.approvalStep && row.approvalSteps ? (
              <span className="text-xs text-muted-foreground tabular-nums">{tSafe("hr.approvals.stepOf", "Step {step} of {steps}", { step: row.approvalStep, steps: row.approvalSteps })}</span>
            ) : null}
          </div>
        ),
      },
      {
        id: "by",
        header: tSafe("hr.leave.decision.enteredBy", "Entered by"),
        cell: (row) => <span className="text-muted-foreground">{row.requestedByName ?? "—"}</span>,
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
    ],
    [tSafe, text],
  );

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.leave.list.title", "Leave requests") });

  const total = rows.length;
  const visible = rows.slice((page - 1) * pageSize, page * pageSize);

  return (
    <>
      {/* One header and one set of tabs (P-C-7): the page's own, with the button in it; the statuses are chips on the toolbar row. */}
      {canManage ? (
        <HrHeaderActions>
          <Button type="button" onClick={() => setEntering(true)}>
            <CalendarPlus className="h-4 w-4" aria-hidden />
            {tSafe("hr.leave.request.title", "Enter leave")}
          </Button>
        </HrHeaderActions>
      ) : null}
      <DataTable
        data={visible}
        columns={columns}
        keyField="id"
        isLoading={loading}
        loadingMode="rows"
        toolbarActions={header.toolbarActions}
        toolbarLayout={header.toolbarLayout}
        tabsVariant="pills"
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        tabs={tabs}
        activeTab={status}
        onTabChange={setStatus}
        searchable
        searchPlaceholder={tSafe("hr.leave.request.searchEmployee", "Name or number")}
        searchValue={search}
        onSearchChange={setSearch}
        filters={filterDefs}
        filterValues={filters}
        onFilterChange={(id, value) => setFilters((current) => ({ ...current, [id]: value }))}
        pagination={{ page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        onRowClick={(row) => setOpened(row.id)}
        emptyMessage={status === "pending" ? tSafe("hr.leave.list.nonePending", "No leave waiting for a decision.") : tSafe("hr.leave.list.empty", "No leave requests here.")}
      />
      <LeaveDecisionDialog requestId={opened} onOpenChange={(open) => !open && setOpened(null)} canManage={canManage} onDone={changed} />
      {canManage ? <LeaveRequestDialog open={entering} onOpenChange={setEntering} setup={setup} onSaved={changed} /> : null}
    </>
  );
}
