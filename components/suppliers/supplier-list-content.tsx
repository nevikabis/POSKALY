"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { Download } from "@/components/icons/i/download";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Truck } from "@/components/icons/i/truck";
import { DataTable, PersonCell, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { StatusBadge } from "@/components/common/status-badge";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import type { ListResult } from "@/lib/api/list-query";
import type { SupplierListCounts, SupplierRow } from "@/lib/suppliers/supplier-types";

const ANY = "all";
const PAGE_SIZE = 20;

type ListResponse = ListResult<SupplierRow> & { counts: SupplierListCounts };

/**
 * Suppliers: who the business buys from, who to call there, their payment
 * terms and what is owed to them. Search by name, code, phone or email.
 */
export function SupplierListContent({
  canCreate,
  canEdit,
  canDelete,
  canExport,
  canSeeBalance,
}: {
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
  /** `suppliers.view_balance`: the "We owe" column and the "Owed money" tab. */
  canSeeBalance: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { confirm } = useConfirmation();
  const { formatPrice } = useCurrency();
  const [result, setResult] = useState<ListResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [tab, setTab] = useState(ANY);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (tab !== ANY) params.set("status", tab);
    return params;
  }, [search, tab]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams(query);
      params.set("page", String(page));
      params.set("limit", String(pageSize));
      setResult(await apiClient.get<ListResponse>(`/api/suppliers?${params.toString()}`));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("suppliers.listFailed", "Suppliers could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [page, pageSize, query, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const setArchived = useCallback(
    async (row: SupplierRow, archived: boolean) => {
      try {
        await apiClient.patch(`/api/suppliers/${row.id}`, { isActive: !archived });
        toast.success(archived ? tSafe("suppliers.archived", "Supplier archived") : tSafe("suppliers.restored", "Supplier restored"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("suppliers.form.saveFailed", "The supplier was not saved")));
      }
    },
    [load, tSafe],
  );

  const remove = useCallback(
    async (row: SupplierRow) => {
      const confirmed = await confirm({
        title: tSafe("suppliers.deleteTitle", "Delete {name}?", { name: row.name }),
        description: tSafe("suppliers.deleteDescription", "Only a supplier with no history can be deleted. Anyone with purchases or notes is archived instead."),
        confirmText: tSafe("customers.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/suppliers/${row.id}`);
        toast.success(tSafe("suppliers.deleted", "{name} was deleted", { name: row.name }));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("suppliers.deleteFailed", "The supplier was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const columns = useMemo<DataTableColumn<SupplierRow>[]>(
    () => [
      {
        id: "supplier",
        header: tSafe("suppliers.columns.supplier", "Supplier"),
        cell: (row) => (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <PersonCell
              name={row.name}
              subtitle={[row.code, row.contactName, formatPartyPhone(row.phone), row.email].filter(Boolean).join(" · ") || "—"}
            />
            {!row.isActive ? <StatusBadge domain="customer" state="archived" label={tSafe("customers.status.archived", "Archived")} /> : null}
          </div>
        ),
      },
      {
        id: "terms",
        header: tSafe("suppliers.columns.terms", "Terms"),
        className: "w-[130px]",
        cell: (row) => (
          <span className="text-small">
            {row.paymentTermsDays > 0
              ? tSafe("suppliers.termsDays", "{days} days", { days: row.paymentTermsDays })
              : tSafe("suppliers.onReceipt", "On receipt")}
          </span>
        ),
      },
      ...(canSeeBalance
        ? [
            {
              id: "payable",
              header: tSafe("suppliers.kpi.payable", "We owe"),
              className: "w-[130px] text-end",
              headerClassName: "text-end",
              cell: (row: SupplierRow) => (
                <span className={`text-small tabular-nums ${(row.payable ?? 0) > 0 ? "font-medium" : "text-ink-3"}`}>{formatPrice(row.payable ?? 0)}</span>
              ),
            },
          ]
        : []),
    ],
    [canSeeBalance, formatPrice, tSafe],
  );

  const rowActions = useCallback(
    (row: SupplierRow): DataTableAction[] => [
      { id: "open", label: tSafe("customers.open", "Open"), icon: <Pencil className="h-4 w-4" />, onClick: () => router.push(`/suppliers/${row.id}`) },
      ...(canEdit
        ? [
            {
              id: "archive",
              label: row.isActive ? tSafe("customers.archive", "Archive") : tSafe("customers.restore", "Restore"),
              icon: row.isActive ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />,
              onClick: () => void setArchived(row, row.isActive),
            },
          ]
        : []),
      ...(canDelete
        ? [
            {
              id: "delete",
              label: tSafe("customers.delete", "Delete"),
              icon: <Trash2 className="h-4 w-4" />,
              variant: "destructive" as const,
              onClick: () => void remove(row),
            },
          ]
        : []),
    ],
    [canDelete, canEdit, remove, router, setArchived, tSafe],
  );

  const counts = result?.counts;
  // Export sits beside the search box, as on the other lists.
  const tableHeader = buildAdminCommerceTableHeader({
    title: tSafe("suppliers.title", "Suppliers"),
    addAction: canCreate
      ? { id: "add", label: tSafe("suppliers.add", "Add supplier"), icon: <Plus className="h-4 w-4" />, onClick: () => router.push("/suppliers/new") }
      : undefined,
    importExportAction: canExport
      ? {
          id: "toolbar-export",
          label: tSafe("customers.export", "Export"),
          icon: <Download className="h-4 w-4" />,
          variant: "outline",
          onClick: () => window.location.assign(`/api/suppliers/export?${query.toString()}`),
        }
      : undefined,
  });
  return (
    <DataTable
      data={result?.items ?? []}
      columns={columns}
      keyField="id"
      isLoading={isLoading}
      title={tableHeader.title}
      titleIcon={<Truck className="h-5 w-5" />}
      tabs={[
        { id: ANY, label: tSafe("common.all", "All"), count: counts?.all },
        { id: "active", label: tSafe("customers.status.active", "Active"), count: counts?.active },
        ...(canSeeBalance ? [{ id: "owed", label: tSafe("suppliers.status.owed", "Owed money"), count: counts?.owed ?? undefined }] : []),
        { id: "archived", label: tSafe("customers.status.archived", "Archived"), count: counts?.archived },
      ]}
      activeTab={tab}
      onTabChange={(next) => {
        setTab(next);
        setPage(1);
      }}
      actions={tableHeader.actions}
      toolbarActions={tableHeader.toolbarActions}
      toolbarLayout={tableHeader.toolbarLayout}
      tabsVariant={tableHeader.tabsVariant}
      filtersVariant={tableHeader.filtersVariant}
      appearance={tableHeader.appearance}
      stackedTopControls={tableHeader.stackedTopControls}
      showToolbarSortButton={tableHeader.showToolbarSortButton}
      searchable
      searchPlaceholder={tSafe("suppliers.searchPlaceholder", "Search by name, code, phone or email…")}
      searchValue={search}
      onSearchChange={(value) => {
        setSearch(value);
        setPage(1);
      }}
      pagination={result ? { page: result.page, pageSize: result.limit, total: result.total, totalPages: result.totalPages } : undefined}
      onPageChange={setPage}
      onPageSizeChange={(size) => {
        setPageSize(size);
        setPage(1);
      }}
      rowHref={(row) => `/suppliers/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={tSafe("customers.columns.actions", "Actions")}
      emptyMessage={tSafe("suppliers.empty", "No suppliers yet. Add the first one.")}
      emptyIcon={<Truck className="h-10 w-10" />}
    />
  );
}
