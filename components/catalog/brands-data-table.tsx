"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { ChevronsUpDown } from "@/components/icons/i/chevrons-up-down";
import { CircleOff } from "@/components/icons/i/circle-off";
import { Download } from "@/components/icons/i/download";
import { FileDown } from "@/components/icons/i/file-down";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Tag } from "@/components/icons/i/tag";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Upload } from "@/components/icons/i/upload";
import {
  DataTable,
  NumberCell,
  ProductCell,
  StatusCell,
  type DataTableAction,
  type DataTableBulkAction,
  type DataTableColumn,
  type DataTableTab,
} from "@/components/ui/data-table";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import {
  CatalogImportDialog,
  downloadCatalogExport,
  downloadCatalogSample,
} from "@/components/catalog/catalog-import-dialog";
import { BRAND_DEFAULT_SORT, BRAND_PAGE_SIZE } from "@/components/catalog/list-defaults";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { BrandRow } from "@/lib/catalog/brands";
import { BRAND_IMPORT_COLUMNS, brandSampleRows } from "@/lib/catalog/import-format";

const LIST_PATH = "/products/brands";
const IMPORT_ENDPOINT = "/api/brands/import-export";
const editHref = (id: string) => `${LIST_PATH}/${id}/edit`;

interface BrandsDataTableProps {
  /** Rows for the current query string, fetched by the page. */
  data: BrandRow[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** `products.import`: the Import entries beside Export. */
  canImport?: boolean;
  /** How many brands each status tab holds; they are the tabs' badges (a reference list has no stat strip, B5). */
  counts?: { total: number; active: number; inactive: number };
}

export function BrandsDataTable({ data, pagination, canCreate, canEdit, canDelete, canImport = false, counts }: BrandsDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { confirm } = useConfirmation();

  const [selectedBrands, setSelectedBrands] = useState<BrandRow[]>([]);
  const [importOpen, setImportOpen] = useState(false);

  const list = useListNavigation<BrandRow>({
    items: data,
    pagination,
    // Column ids are the API's sort fields (name, productCount). The page
    // applies the same default when the URL names none.
    defaultSortBy: BRAND_DEFAULT_SORT,
    defaultSortOrder: "asc",
    defaultPageSize: BRAND_PAGE_SIZE,
  });
  const { refetch } = list;

  // The file holds what the table shows: its search and status tab.
  const exportBrands = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      const search = list.search.trim().slice(0, 100);
      if (search) params.set("search", search);
      if (list.activeTab === "active" || list.activeTab === "inactive") params.set("status", list.activeTab);
      await downloadCatalogExport(IMPORT_ENDPOINT, params, `brands-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success(tSafe("catalog.brands.importExport.exported", "Brands exported"));
    } catch {
      toast.error(tSafe("catalog.brands.importExport.exportFailed", "Brands could not be exported"));
    }
  }, [list.activeTab, list.search, tSafe]);

  const handleDelete = useCallback(
    async (brand: BrandRow) => {
      const confirmed = await confirm({
        title: tSafe("catalog.brands.deleteTitle", "Delete brand"),
        description: tSafe(
          "catalog.brands.deleteDescription",
          "Delete \"{name}\"? This cannot be undone. A brand that products still carry cannot be deleted; change them first.",
          { name: brand.name },
        ),
        confirmText: t("common.delete"),
        cancelText: t("common.cancel"),
        variant: "destructive",
      });

      if (!confirmed) return;

      try {
        await apiClient.delete(`/api/brands/${brand._id}`);
        toast.success(tSafe("catalog.brands.deleted", "Brand deleted"));
        setSelectedBrands((prev) => prev.filter((item) => item._id !== brand._id));
        refetch();
      } catch (error) {
        // A 409 says why (products carry it): show it.
        toast.error(describeApiError(error, tSafe("catalog.brands.deleteFailed", "The brand could not be deleted")));
      }
    },
    [confirm, refetch, t, tSafe],
  );

  const handleBulkDelete = useCallback(
    async (items: BrandRow[]) => {
      const confirmed = await confirm({
        title: tSafe("catalog.brands.bulkDeleteTitle", "Delete brands"),
        description: tSafe(
          "catalog.brands.bulkDeleteDescription",
          "Delete {count} brands? This cannot be undone. Brands that products still carry are skipped.",
          { count: items.length },
        ),
        confirmText: t("common.delete"),
        cancelText: t("common.cancel"),
        variant: "destructive",
      });

      if (!confirmed) return;

      const results = await Promise.allSettled(items.map((brand) => apiClient.delete(`/api/brands/${brand._id}`)));
      const successCount = results.filter((result) => result.status === "fulfilled").length;
      const failIndex = results.findIndex((result) => result.status === "rejected");
      const failCount = items.length - successCount;

      setSelectedBrands([]);
      refetch();

      if (successCount > 0) {
        toast.success(tSafe("catalog.brands.bulkDeleted", "{count} brands deleted", { count: successCount }));
      }
      if (failCount > 0) {
        const failure = results[failIndex] as PromiseRejectedResult;
        toast.error(tSafe("catalog.brands.bulkDeleteFailed", "{count} brands could not be deleted", { count: failCount }), {
          description: `${items[failIndex].name}: ${describeApiError(failure.reason, tSafe("catalog.brands.deleteFailed", "The brand could not be deleted"))}`,
        });
      }
    },
    [confirm, refetch, t, tSafe],
  );

  const handleBulkStatusUpdate = useCallback(
    async (items: BrandRow[], isActive: boolean) => {
      const results = await Promise.allSettled(
        items.map((brand) => apiClient.put(`/api/brands/${brand._id}`, { isActive })),
      );

      const successCount = results.filter((result) => result.status === "fulfilled").length;
      const failCount = items.length - successCount;

      setSelectedBrands([]);
      refetch();

      if (successCount > 0) {
        toast.success(tSafe("catalog.brands.bulkUpdated", "{count} brands updated", { count: successCount }));
      }
      if (failCount > 0) {
        toast.error(tSafe("catalog.brands.bulkUpdateFailed", "{count} brands could not be updated", { count: failCount }));
      }
    },
    [refetch, tSafe],
  );

  const columns = useMemo<DataTableColumn<BrandRow>[]>(
    () => [
      {
        id: "name",
        header: t("admin.productForm.fields.brand"),
        sortable: true,
        cell: (row) => (
          <ProductCell
            image={row.logo}
            title={row.name}
            subtitle={`/${row.slug}`}
            href={canEdit ? editHref(row._id) : undefined}
          />
        ),
        className: "w-[420px]",
      },
      {
        id: "productCount",
        header: t("common.products"),
        sortable: true,
        cell: (row) => <NumberCell value={row.productCount ?? 0} />,
        className: "w-[90px]",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <StatusCell status={row.isActive ? "active" : "inactive"} />,
        className: "w-[110px]",
        role: "status",
      },
    ],
    [canEdit, t],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all"), count: counts?.total },
      { id: "active", label: tSafe("catalog.status.active", "Active"), count: counts?.active },
      { id: "inactive", label: tSafe("catalog.status.inactive", "Inactive"), count: counts?.inactive },
    ],
    [counts, t, tSafe],
  );

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("catalog.brands.title", "Brands"),
        addAction: canCreate
          ? {
              id: "add",
              label: tSafe("catalog.brands.addBrand", "Add brand"),
              href: `${LIST_PATH}/new`,
              icon: <Plus className="h-4 w-4" />,
              variant: "default",
            }
          : undefined,
        importExportAction: canImport
          ? {
              id: "import-export",
              label: t("admin.productsDataTable.actions.importExport"),
              icon: <ChevronsUpDown className="h-4 w-4" />,
              variant: "outline",
              items: [
                { id: "toolbar-export", label: t("admin.productsDataTable.actions.export"), icon: <Download className="h-4 w-4" />, onClick: () => void exportBrands() },
                { id: "toolbar-import", label: t("admin.productsDataTable.actions.import"), icon: <Upload className="h-4 w-4" />, onClick: () => setImportOpen(true) },
                {
                  id: "toolbar-import-sample",
                  label: t("admin.productsDataTable.actions.downloadSample"),
                  icon: <FileDown className="h-4 w-4" />,
                  onClick: () => downloadCatalogSample({ filename: "brands-sample.csv", rows: brandSampleRows() }),
                },
              ],
            }
          : {
              id: "export",
              label: t("admin.productsDataTable.actions.export"),
              icon: <Download className="h-4 w-4" />,
              variant: "outline",
              onClick: () => void exportBrands(),
            },
      }),
    [canCreate, canImport, exportBrands, t, tSafe],
  );

  const bulkActions = useMemo<DataTableBulkAction<BrandRow>[]>(() => {
    const actions: DataTableBulkAction<BrandRow>[] = [];
    if (canEdit) {
      actions.push(
        {
          id: "activate",
          label: tSafe("catalog.bulk.setActive", "Set active"),
          icon: <CheckCircle2 className="h-4 w-4" />,
          variant: "outline",
          onClick: (items) => handleBulkStatusUpdate(items, true),
        },
        {
          id: "deactivate",
          label: tSafe("catalog.bulk.setInactive", "Set inactive"),
          icon: <CircleOff className="h-4 w-4" />,
          variant: "outline",
          onClick: (items) => handleBulkStatusUpdate(items, false),
        },
      );
    }
    if (canDelete) {
      actions.push({
        id: "delete",
        label: t("common.delete"),
        icon: <Trash2 className="h-4 w-4" />,
        variant: "destructive",
        onClick: handleBulkDelete,
      });
    }
    return actions;
  }, [canDelete, canEdit, handleBulkDelete, handleBulkStatusUpdate, t, tSafe]);

  const rowActions = useCallback(
    (row: BrandRow): DataTableAction[] => {
      const actions: DataTableAction[] = [];
      if (canEdit) {
        actions.push({
          id: "edit",
          label: t("common.edit"),
          icon: <Pencil className="h-4 w-4" />,
          href: editHref(row._id),
          next: true,
        });
      }
      if (canDelete) {
        actions.push({
          id: "delete",
          label: t("common.delete"),
          icon: <Trash2 className="h-4 w-4" />,
          variant: "destructive",
          onClick: () => handleDelete(row),
        });
      }
      return actions;
    },
    [canDelete, canEdit, handleDelete, t],
  );

  const hasRowActions = canEdit || canDelete;

  return (
    <>
      {canImport ? (
        <CatalogImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          endpoint={IMPORT_ENDPOINT}
          onImported={() => {
            list.handlePageChange(1);
            refetch();
          }}
          title={tSafe("catalog.brands.importExport.title", "Import brands")}
          description={tSafe("catalog.brands.importExport.description", "Add or update brands from a CSV file. Only the name column is required.")}
          rules={[
            tSafe(
              "catalog.brands.importExport.ruleMatch",
              "A row updates the brand with its id, else its slug, else its name; otherwise it creates one.",
            ),
          ]}
          columns={BRAND_IMPORT_COLUMNS}
          sample={{ filename: "brands-sample.csv", rows: brandSampleRows() }}
        />
      ) : null}
      <DataTable
        data={list.items}
        columns={columns}
        keyField="_id"
        isLoading={list.isLoading}
        loadingMode="rows"
        title={tableHeader.title}
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        actions={tableHeader.actions}
        selectable={bulkActions.length > 0}
        selectedItems={selectedBrands}
        onSelectionChange={setSelectedBrands}
        bulkActions={bulkActions}
        searchable
        searchPlaceholder={t("admin.productForm.placeholders.searchBrands")}
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        toolbarActions={tableHeader.toolbarActions}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        sortColumn={list.sortBy}
        sortDirection={list.sortOrder}
        onSortChange={list.handleSortChange}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        rowActions={hasRowActions ? rowActions : undefined}
        rowActionsHeader={t("common.actions")}
        onRowClick={canEdit ? (row) => router.push(editHref(row._id)) : undefined}
        emptyMessage={tSafe("catalog.brands.emptyList", "No brands yet. Add one to group and filter your products by it.")}
        emptyIcon={<Tag className="h-8 w-8" />}
      />
    </>
  );
}
