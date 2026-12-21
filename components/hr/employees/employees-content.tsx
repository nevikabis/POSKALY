"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Building2 } from "@/components/icons/i/building-2";
import { Download } from "@/components/icons/i/download";
import { Eye } from "@/components/icons/i/eye";
import { FileUp } from "@/components/icons/i/file-up";
import { KeyRound } from "@/components/icons/i/key-round";
import { Plus } from "@/components/icons/i/plus";
import { Badge } from "@/components/ui/badge";
import { PersonAvatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { HrHeaderActions } from "@/components/hr/hr-page-shell";
import { DataTable, TextCell, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeeListResult } from "@/lib/hr/employees";
import type { EmployeeListRow } from "@/lib/hr/employee-view";
import { EMPLOYMENT_TYPES } from "@/lib/hr/hr-values";
import { DepartmentsDialog } from "./departments-dialog";
import { EmployeeCreateDialog } from "./employee-create-dialog";
import { EmployeeImportDialog } from "./employee-import-dialog";
import { EmployeeStatusBadge, employmentTypeLabel, formatDay, useEmployeeLookups } from "./employee-ui";

const FILTER_IDS = ["location", "department", "employmentType", "login", "hired"] as const;
type FilterId = (typeof FILTER_IDS)[number];

/**
 * HR → Employees (docs/HRM_PLAN.md §6.3 W1-A): everyone who works here, with
 * or without a login. Search by name, number or phone; filter by branch,
 * department, employment, login and start date. The list carries the work
 * tier only, whoever looks (P4); a branch-bound manager sees the people of
 * their branches.
 */
export function EmployeesContent({ permissions }: HrContentProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const can = (key: string) => hasPermission(permissions, key);
  const canManage = can("hr.manage_employees");
  const { branches, departments, reloadDepartments } = useEmployeeLookups();

  const [status, setStatus] = useState("active");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<Record<FilterId, string>>({ location: "all", department: "all", employmentType: "all", login: "all", hired: "all" });
  const [sort, setSort] = useState<{ by: string; order: "asc" | "desc" }>({ by: "name", order: "asc" });
  const [page, setPage] = useState({ page: 1, limit: 20 });
  const [result, setResult] = useState<EmployeeListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<"add" | "departments" | "import" | null>(null);

  const query = useMemo(
    () => ({
      page: page.page,
      limit: page.limit,
      search: search.trim() || undefined,
      status,
      locationId: filters.location,
      departmentId: filters.department,
      employmentType: filters.employmentType,
      login: filters.login,
      hired: filters.hired,
      sortBy: sort.by,
      sortOrder: sort.order,
    }),
    [filters, page, search, sort, status],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setResult(await apiClient.get<EmployeeListResult>("/api/hr/employees", { query }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.employees.loadFailed", "The employees could not be loaded")));
    } finally {
      setLoading(false);
    }
  }, [query, tSafe]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const columns = useMemo<DataTableColumn<EmployeeListRow>[]>(
    () => [
      {
        id: "name",
        sortable: true,
        header: tSafe("hr.employees.columns.name", "Name"),
        // The number sits under the name, so the table fits at 1440 with its actions (hr 04); the avatar colour is the person's id's (S-C-14).
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-3">
            <PersonAvatar name={row.name} id={row.id} className="size-9" />
            <div className="min-w-0">
              <p className="truncate font-medium">{row.name}</p>
              <p className="truncate text-xs text-ink-3">
                <span className="font-mono">{row.code}</span>
                {row.jobTitle ? ` · ${row.jobTitle}` : ""}
              </p>
            </div>
          </div>
        ),
      },
      // The number is in the name cell; this column is how to sort by it (show it from the Columns menu, then click its header).
      { id: "code", sortable: true, defaultHidden: true, header: tSafe("hr.employees.columns.code", "Number"), cell: (row) => <span className="font-mono text-sm">{row.code}</span>, className: "w-[130px]" },
      {
        id: "department",
        header: tSafe("hr.employees.columns.department", "Department"),
        cell: (row) => <TextCell value={row.departmentName ?? "—"} />,
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "branch",
        header: tSafe("hr.employees.columns.branch", "Home branch"),
        cell: (row) => <TextCell value={row.homeLocationName} />,
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "type",
        header: tSafe("hr.employees.columns.type", "Employment"),
        cell: (row) => <TextCell value={employmentTypeLabel(tSafe, row.employmentType)} />,
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "login",
        header: tSafe("hr.employees.columns.login", "Login"),
        cell: (row) =>
          row.hasLogin ? (
            <Badge variant="outline" className="gap-1">
              <KeyRound className="h-3 w-3" />
              {tSafe("hr.employees.login.has", "Has a login")}
            </Badge>
          ) : (
            <span className="text-muted-foreground text-sm">{tSafe("hr.employees.login.none", "No login")}</span>
          ),
        className: "hidden lg:table-cell w-[140px]",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "hireDate",
        sortable: true,
        header: tSafe("hr.employees.columns.hireDate", "Started"),
        cell: (row) => <span className="text-sm">{formatDay(row.hireDate, locale)}</span>,
        className: "hidden xl:table-cell w-[130px]",
        headerClassName: "hidden xl:table-cell",
      },
      // Status last (B4).
      { id: "status", header: t("common.status"), cell: (row) => <EmployeeStatusBadge status={row.status} />, className: "w-[110px]" },
    ],
    [locale, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "active", label: tSafe("hr.employees.status.active", "Employed") },
      { id: "ended", label: tSafe("hr.employees.status.ended", "Left") },
      { id: "all", label: t("common.all") },
    ],
    [t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date()), [locale, tSafe]);
  const filterList = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "location",
        label: tSafe("hr.employees.columns.branch", "Home branch"),
        type: "select",
        options: [{ label: tSafe("hr.employees.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
      {
        id: "department",
        label: tSafe("hr.employees.columns.department", "Department"),
        type: "select",
        options: [
          { label: tSafe("hr.employees.filters.allDepartments", "All departments"), value: "all" },
          { label: tSafe("hr.employees.fields.noDepartment", "No department"), value: "none" },
          ...departments.map((department) => ({ label: department.name, value: department.id })),
        ],
      },
      {
        id: "employmentType",
        label: tSafe("hr.employees.columns.type", "Employment"),
        type: "select",
        options: [{ label: t("common.all"), value: "all" }, ...EMPLOYMENT_TYPES.map((type) => ({ label: employmentTypeLabel(tSafe, type), value: type }))],
      },
      {
        id: "login",
        label: tSafe("hr.employees.columns.login", "Login"),
        type: "select",
        options: [
          { label: t("common.all"), value: "all" },
          { label: tSafe("hr.employees.login.has", "Has a login"), value: "with" },
          { label: tSafe("hr.employees.login.none", "No login"), value: "without" },
        ],
      },
      { id: "hired", label: tSafe("hr.employees.columns.hireDate", "Started"), type: "date", date: { locale, ...datePicker } },
    ],
    [branches, datePicker, departments, locale, t, tSafe],
  );

  const exportHref = useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (key !== "page" && key !== "limit" && value !== undefined && value !== "all") params.set(key, String(value));
    }
    return `/api/hr/employees/export?${params.toString()}`;
  }, [query]);

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("hr.common.pages.employees.title", "Employees"),
        importExportAction: {
          id: "files",
          label: tSafe("hr.employees.files", "Import / export"),
          icon: <Download className="h-4 w-4" />,
          variant: "outline",
          items: [
            { id: "export", label: tSafe("hr.employees.export", "Export CSV"), icon: <Download className="h-4 w-4" />, onClick: () => window.open(exportHref, "_self") },
            ...(canManage ? [{ id: "import", label: tSafe("hr.employees.import.title", "Import employees"), icon: <FileUp className="h-4 w-4" />, onClick: () => setDialog("import") }] : []),
          ],
        },
      }),
    [canManage, exportHref, tSafe],
  );

  const open = (row: EmployeeListRow) => router.push(`/hr/employees/${row.id}`);
  const rowActions = (row: EmployeeListRow): DataTableAction[] => [{ id: "open", label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => open(row) }];

  return (
    <>
      {/* One header (S-C-4): the page's own, with these two actions in it. */}
      <HrHeaderActions>
        <Button type="button" variant="outline" onClick={() => setDialog("departments")}>
          <Building2 className="h-4 w-4" aria-hidden />
          {tSafe("hr.employees.departments.title", "Departments")}
        </Button>
        {canManage ? (
          <Button type="button" onClick={() => setDialog("add")}>
            <Plus className="h-4 w-4" aria-hidden />
            {tSafe("hr.employees.add", "Add employee")}
          </Button>
        ) : null}
      </HrHeaderActions>
      <DataTable
        data={result?.items ?? []}
        columns={columns}
        keyField="id"
        columnsKey="hr-employees"
        isLoading={loading}
        loadingMode="rows"
        tabs={tabs}
        activeTab={status}
        onTabChange={(tab) => {
          setStatus(tab);
          setPage((current) => ({ ...current, page: 1 }));
        }}
        toolbarActions={header.toolbarActions}
        searchable
        searchPlaceholder={tSafe("hr.employees.search", "Search by name, number or phone")}
        searchValue={search}
        onSearchChange={(value) => {
          setSearch(value);
          setPage((current) => ({ ...current, page: 1 }));
        }}
        filters={filterList}
        filterValues={filters}
        onFilterChange={(id, value) => {
          setFilters((current) => ({ ...current, [id]: value }));
          setPage((current) => ({ ...current, page: 1 }));
        }}
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        sortColumn={sort.by}
        sortDirection={sort.order}
        onSortChange={(by, order) => setSort({ by, order })}
        pagination={{ page: result?.page ?? page.page, pageSize: page.limit, total: result?.total ?? 0, totalPages: result?.totalPages ?? 1 }}
        onPageChange={(next) => setPage((current) => ({ ...current, page: next }))}
        onPageSizeChange={(limit) => setPage({ page: 1, limit })}
        onRowClick={open}
        rowActions={rowActions}
        rowActionsHeader={t("common.actions")}
        rowActionsVariant="dropdown"
        emptyMessage={tSafe("hr.employees.empty", "No employees found")}
      />
      {canManage ? (
        <EmployeeCreateDialog
          key={branches.length}
          open={dialog === "add"}
          onOpenChange={(next) => setDialog(next ? "add" : null)}
          branches={branches}
          departments={departments}
          onCreated={(employee) => router.push(`/hr/employees/${employee.id}`)}
        />
      ) : null}
      <DepartmentsDialog
        open={dialog === "departments"}
        onOpenChange={(next) => setDialog(next ? "departments" : null)}
        departments={departments}
        canManage={canManage}
        onChanged={async () => {
          await reloadDepartments();
          void load();
        }}
      />
      {canManage ? (
        <EmployeeImportDialog
          open={dialog === "import"}
          onOpenChange={(next) => setDialog(next ? "import" : null)}
          tiers={{ private: can("hr.view_private"), pay: can("hr.view_pay") }}
          onFinished={() => {
            void reloadDepartments();
            void load();
          }}
        />
      ) : null}
    </>
  );
}
