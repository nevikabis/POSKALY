"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { ChevronsUpDown } from "@/components/icons/i/chevrons-up-down";
import { CircleOff } from "@/components/icons/i/circle-off";
import { CornerDownRight } from "@/components/icons/i/corner-down-right";
import { Download } from "@/components/icons/i/download";
import { FileDown } from "@/components/icons/i/file-down";
import { FolderTree } from "@/components/icons/i/folder-tree";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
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
  type DataTablePaginationType,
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
import { CategoryIcon } from "@/components/catalog/category-icon";
import { CATEGORY_DEFAULT_SORT, type CategorySort } from "@/components/catalog/list-defaults";
import { formatTaxGroupLabel } from "@/components/catalog/tax-group-label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CategoryRow } from "@/lib/catalog/categories";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { CATEGORY_IMPORT_COLUMNS, categorySampleRows } from "@/lib/catalog/import-format";
import type { ProductFormTaxGroup } from "@/lib/products/form-options-types";
import { cn } from "@/lib/utils";

const LIST_PATH = "/products/categories";
const IMPORT_ENDPOINT = "/api/categories/import-export";
const editHref = (id: string) => `${LIST_PATH}/${id}/edit`;

/** Start padding per tree level (0-based), so a sub-category reads as one. */
const LEVEL_INDENT = ["", "ps-4", "ps-8"];

interface TreeCategory extends CategoryRow {
  /** 0 for a department. */
  level: number;
  ancestorNames: string[];
}

interface CategoriesDataTableProps {
  /** Every category, flat (the page reads them all so a filtered row keeps its parents). */
  categories: CategoryRow[];
  taxGroups: ProductFormTaxGroup[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** `products.import`: the Import entries beside Export. */
  canImport?: boolean;
  initialPage?: number;
  initialSearch?: string;
  initialStatus?: string;
  initialSortBy?: CategorySort;
  initialSortOrder?: "asc" | "desc";
}

export function CategoriesDataTable({
  categories,
  taxGroups,
  canCreate,
  canEdit,
  canDelete,
  canImport = false,
  initialPage = 1,
  initialSearch = "",
  initialStatus = "all",
  initialSortBy = CATEGORY_DEFAULT_SORT,
  initialSortOrder = "asc",
}: CategoriesDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { confirm } = useConfirmation();
  const [isRefreshing, startRefresh] = useTransition();

  const [selectedCategories, setSelectedCategories] = useState<TreeCategory[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [pagination, setPagination] = useState<DataTablePaginationType>({
    page: initialPage,
    pageSize: 10,
    total: 0,
    totalPages: 1,
  });
  const [searchValue, setSearchValue] = useState(initialSearch);
  const [activeTab, setActiveTab] = useState(initialStatus);
  const [sortColumn, setSortColumn] = useState<string>(initialSortBy);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">(initialSortOrder);

  const refresh = useCallback(() => {
    startRefresh(() => router.refresh());
  }, [router]);

  const taxGroupLabels = useMemo(
    () => new Map(taxGroups.map((group) => [group._id, formatTaxGroupLabel(group, locale)])),
    [locale, taxGroups],
  );

  // Build tree-ordered list (DFS): parents come first, then their children,
  // recursively, siblings sorted by the chosen column. Each node carries its
  // level so the row can render indented under its parent.
  const treeOrderedCategories = useMemo<TreeCategory[]>(() => {
    if (categories.length === 0) return [];

    const ROOT_KEY = "__root__";
    const ids = new Set(categories.map((cat) => cat._id));
    const childrenByParent = new Map<string, CategoryRow[]>();
    for (const cat of categories) {
      // A category whose parent is gone still shows, as a top-level row.
      const key = cat.parentId && ids.has(cat.parentId) ? cat.parentId : ROOT_KEY;
      const arr = childrenByParent.get(key);
      if (arr) arr.push(cat);
      else childrenByParent.set(key, [cat]);
    }

    const sortDir = sortDirection === "asc" ? 1 : -1;
    const compare = (a: CategoryRow, b: CategoryRow) => {
      if (sortColumn === "products") {
        return (a.productCount - b.productCount) * sortDir || a.name.localeCompare(b.name);
      }
      if (sortColumn === "name") return a.name.localeCompare(b.name) * sortDir;
      // Display order: what the till shows first.
      return (a.order - b.order || a.name.localeCompare(b.name)) * sortDir;
    };
    childrenByParent.forEach((arr) => arr.sort(compare));

    const result: TreeCategory[] = [];
    const visited = new Set<string>();
    const visit = (parentKey: string, level: number, ancestors: string[]) => {
      for (const child of childrenByParent.get(parentKey) ?? []) {
        if (visited.has(child._id)) continue;
        visited.add(child._id);
        result.push({ ...child, level, ancestorNames: ancestors });
        visit(child._id, level + 1, [...ancestors, child.name]);
      }
    };
    visit(ROOT_KEY, 0, []);
    // Anything a broken parent chain kept out of the walk still shows.
    for (const cat of categories) {
      if (!visited.has(cat._id)) result.push({ ...cat, level: 0, ancestorNames: [] });
    }
    return result;
  }, [categories, sortColumn, sortDirection]);

  // Apply search + status filter while preserving hierarchy: when a category
  // matches, all of its ancestors are kept too so the chain is visible.
  const filteredCategories = useMemo<TreeCategory[]>(() => {
    if (treeOrderedCategories.length === 0) return [];

    const searchLower = searchValue.trim().toLowerCase();
    const hasSearch = searchLower.length > 0;
    const hasStatus = activeTab === "active" || activeTab === "inactive";
    if (!hasSearch && !hasStatus) return treeOrderedCategories;

    const matches = (c: TreeCategory) => {
      if (hasStatus && ((activeTab === "active" && !c.isActive) || (activeTab === "inactive" && c.isActive))) {
        return false;
      }
      if (hasSearch && !c.name.toLowerCase().includes(searchLower) && !c.slug.toLowerCase().includes(searchLower)) {
        return false;
      }
      return true;
    };

    const byId = new Map(categories.map((c) => [c._id, c]));
    const keep = new Set<string>();
    for (const cat of treeOrderedCategories) {
      if (!matches(cat)) continue;
      let cursor: CategoryRow | undefined = cat;
      while (cursor) {
        if (keep.has(cursor._id)) break;
        keep.add(cursor._id);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
    }
    return treeOrderedCategories.filter((c) => keep.has(c._id));
  }, [treeOrderedCategories, categories, searchValue, activeTab]);

  const tablePagination = useMemo<DataTablePaginationType>(() => {
    const total = filteredCategories.length;
    const totalPages = Math.max(1, Math.ceil(total / pagination.pageSize));
    return {
      ...pagination,
      page: Math.min(Math.max(1, pagination.page), totalPages),
      total,
      totalPages,
    };
  }, [filteredCategories.length, pagination]);

  const paginatedCategories = useMemo<TreeCategory[]>(() => {
    const start = (tablePagination.page - 1) * tablePagination.pageSize;
    return filteredCategories.slice(start, start + tablePagination.pageSize);
  }, [filteredCategories, tablePagination.page, tablePagination.pageSize]);

  // Update URL params without triggering a navigation: the rows are all here.
  const updateUrlParams = useCallback(
    (updates: Record<string, string | undefined>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value && value !== "all" && value !== "") {
          params.set(key, value);
        } else {
          params.delete(key);
        }
      });
      const search = params.toString();
      window.history.replaceState(null, "", search ? `?${search}` : window.location.pathname);
    },
    [searchParams],
  );

  const handleSearch = useCallback(
    (value: string) => {
      setSearchValue(value);
      setPagination((prev) => ({ ...prev, page: 1 }));
      updateUrlParams({ search: value, page: undefined });
    },
    [updateUrlParams],
  );

  const handleTabChange = useCallback(
    (tabId: string) => {
      setActiveTab(tabId);
      setPagination((prev) => ({ ...prev, page: 1 }));
      updateUrlParams({ status: tabId, page: undefined });
    },
    [updateUrlParams],
  );

  const handlePageChange = useCallback(
    (page: number) => {
      setPagination((prev) => ({ ...prev, page }));
      updateUrlParams({ page: page > 1 ? page.toString() : undefined });
    },
    [updateUrlParams],
  );

  const handlePageSizeChange = useCallback(
    (pageSize: number) => {
      setPagination((prev) => ({ ...prev, page: 1, pageSize }));
      updateUrlParams({ page: undefined });
    },
    [updateUrlParams],
  );

  const handleSortChange = useCallback(
    (column: string, direction: "asc" | "desc") => {
      setSortColumn(column);
      setSortDirection(direction);
      updateUrlParams({ sortBy: column, sortOrder: direction, page: undefined });
    },
    [updateUrlParams],
  );

  const handleDelete = useCallback(
    async (category: TreeCategory) => {
      const confirmed = await confirm({
        title: t("admin.categoriesDataTable.dialogs.deleteSingle.title"),
        description: tSafe(
          "catalog.categories.deleteDescription",
          "Delete \"{name}\"? A category that still holds subcategories or products cannot be deleted; move them first.",
          { name: category.name },
        ),
        confirmText: t("admin.categoriesDataTable.dialogs.deleteSingle.confirm"),
        cancelText: t("admin.categoriesDataTable.dialogs.deleteSingle.cancel"),
        variant: "destructive",
      });

      if (!confirmed) return;

      try {
        await apiClient.delete(`/api/categories/${category._id}`);
        toast.success(t("admin.categoriesDataTable.toasts.deleteSingleSuccess"));
        setSelectedCategories((prev) => prev.filter((item) => item._id !== category._id));
        refresh();
      } catch (error) {
        // A 409 says why (subcategories or products): show it.
        toast.error(describeApiError(error, t("admin.categoriesDataTable.toasts.deleteSingleError")));
      }
    },
    [confirm, refresh, t, tSafe],
  );

  const handleBulkDelete = useCallback(
    async (items: TreeCategory[]) => {
      const confirmed = await confirm({
        title: t("admin.categoriesDataTable.dialogs.deleteBulk.title"),
        description: t("admin.categoriesDataTable.dialogs.deleteBulk.description", { count: items.length }),
        confirmText: t("admin.categoriesDataTable.dialogs.deleteBulk.confirm"),
        cancelText: t("admin.categoriesDataTable.dialogs.deleteBulk.cancel"),
        variant: "destructive",
      });

      if (!confirmed) return;

      // Deepest first, one at a time: a parent is refused while its
      // subcategories exist, so a whole selected branch goes leaves-up.
      const ordered = [...items].sort((a, b) => b.level - a.level);
      let deleted = 0;
      let firstFailure: { name: string; error: unknown } | null = null;
      for (const category of ordered) {
        try {
          await apiClient.delete(`/api/categories/${category._id}`);
          deleted += 1;
        } catch (error) {
          firstFailure ??= { name: category.name, error };
        }
      }

      setSelectedCategories([]);
      refresh();

      if (deleted > 0) {
        toast.success(t("admin.categoriesDataTable.toasts.deleteBulkSuccess", { count: deleted }));
      }
      if (firstFailure) {
        toast.error(t("admin.categoriesDataTable.toasts.deleteBulkError"), {
          description: `${firstFailure.name}: ${describeApiError(firstFailure.error, t("admin.categoriesDataTable.toasts.deleteSingleError"))}`,
        });
      }
    },
    [confirm, refresh, t],
  );

  const handleBulkStatusUpdate = useCallback(
    async (items: TreeCategory[], isActive: boolean) => {
      const statusLabel = isActive
        ? t("admin.categoriesDataTable.status.active")
        : t("admin.categoriesDataTable.status.inactive");
      const confirmed = await confirm({
        title: isActive
          ? t("admin.categoriesDataTable.dialogs.activate.title")
          : t("admin.categoriesDataTable.dialogs.deactivate.title"),
        description: t("admin.categoriesDataTable.dialogs.updateStatus.description", {
          count: items.length,
          status: statusLabel,
        }),
        confirmText: isActive
          ? t("admin.categoriesDataTable.dialogs.activate.confirm")
          : t("admin.categoriesDataTable.dialogs.deactivate.confirm"),
        cancelText: t("admin.categoriesDataTable.dialogs.updateStatus.cancel"),
      });

      if (!confirmed) return;

      const results = await Promise.allSettled(
        items.map((category) => apiClient.put(`/api/categories/${category._id}`, { isActive })),
      );

      const successCount = results.filter((result) => result.status === "fulfilled").length;
      const failCount = items.length - successCount;

      setSelectedCategories([]);
      refresh();

      if (successCount > 0) {
        toast.success(t("admin.categoriesDataTable.toasts.updateSuccess", { count: successCount }));
      }
      if (failCount > 0) {
        toast.error(t("admin.categoriesDataTable.toasts.updateError", { count: failCount }));
      }
    },
    [confirm, refresh, t],
  );

  // The file holds what the table shows: its search and status tab (a match keeps its parents).
  const exportCategories = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      const search = searchValue.trim().slice(0, 100);
      if (search) params.set("search", search);
      if (activeTab === "active" || activeTab === "inactive") params.set("status", activeTab);
      await downloadCatalogExport(IMPORT_ENDPOINT, params, `categories-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success(tSafe("catalog.categories.importExport.exported", "Categories exported"));
    } catch {
      toast.error(tSafe("catalog.categories.importExport.exportFailed", "Categories could not be exported"));
    }
  }, [activeTab, searchValue, tSafe]);

  const columns = useMemo<DataTableColumn<TreeCategory>[]>(
    () => [
      {
        id: "name",
        header: t("admin.categoriesDataTable.columns.category"),
        sortable: true,
        cell: (row) => {
          const subtitle = row.ancestorNames.length > 0 ? row.ancestorNames.join(" > ") : `/${row.slug}`;
          const level = Math.min(row.level, LEVEL_INDENT.length - 1);
          return (
            <div className={cn("flex min-w-0 items-center gap-2", LEVEL_INDENT[level])}>
              {row.level > 0 ? (
                <CornerDownRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
              ) : null}
              <ProductCell
                // A built-in icon is the category's picture, over any image.
                image={isCategoryIcon(row.icon) ? null : row.image}
                imageFallback={isCategoryIcon(row.icon) ? <CategoryIcon icon={row.icon} className="h-5 w-5 text-action-ink" /> : undefined}
                title={row.name}
                subtitle={subtitle}
                href={canEdit ? editHref(row._id) : undefined}
              />
            </div>
          );
        },
        className: "w-[420px]",
      },
      {
        id: "products",
        header: t("admin.categoriesDataTable.columns.products"),
        sortable: true,
        cell: (row) => <NumberCell value={row.productCount ?? 0} />,
        className: "w-[100px]",
      },
      {
        id: "taxGroup",
        header: tSafe("catalog.categories.columns.taxGroup", "Tax group"),
        cell: (row) =>
          row.taxGroupId ? (
            <span className="whitespace-nowrap text-sm">
              {taxGroupLabels.get(row.taxGroupId) ??
                tSafe("catalog.categories.taxGroupUnavailable", "Inactive tax group")}
            </span>
          ) : (
            <span className="text-sm text-muted-foreground">{t("admin.categoriesDataTable.columns.none")}</span>
          ),
        className: "w-[180px]",
      },
      {
        id: "status",
        header: t("admin.categoriesDataTable.columns.status"),
        cell: (row) => <StatusCell status={row.isActive ? "active" : "inactive"} />,
        className: "w-[120px]",
        role: "status",
      },
    ],
    [canEdit, t, tSafe, taxGroupLabels],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      // B5: a reference list has no stat strip; its counts are the tabs' badges.
      { id: "all", label: t("admin.categoriesDataTable.tabs.all"), count: categories.length },
      { id: "active", label: t("admin.categoriesDataTable.tabs.active"), count: categories.filter((category) => category.isActive).length },
      { id: "inactive", label: t("admin.categoriesDataTable.tabs.inactive"), count: categories.filter((category) => !category.isActive).length },
    ],
    [categories, t],
  );

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: t("admin.categoriesDataTable.title"),
        addAction: canCreate
          ? {
              id: "add",
              label: t("admin.categoriesDataTable.actions.addCategory"),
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
                { id: "toolbar-export", label: t("admin.productsDataTable.actions.export"), icon: <Download className="h-4 w-4" />, onClick: () => void exportCategories() },
                { id: "toolbar-import", label: t("admin.productsDataTable.actions.import"), icon: <Upload className="h-4 w-4" />, onClick: () => setImportOpen(true) },
                {
                  id: "toolbar-import-sample",
                  label: t("admin.productsDataTable.actions.downloadSample"),
                  icon: <FileDown className="h-4 w-4" />,
                  onClick: () => downloadCatalogSample({ filename: "categories-sample.csv", rows: categorySampleRows() }),
                },
              ],
            }
          : {
              id: "export",
              label: t("admin.productsDataTable.actions.export"),
              icon: <Download className="h-4 w-4" />,
              variant: "outline",
              onClick: () => void exportCategories(),
            },
      }),
    [canCreate, canImport, exportCategories, t],
  );

  const bulkActions = useMemo<DataTableBulkAction<TreeCategory>[]>(() => {
    const actions: DataTableBulkAction<TreeCategory>[] = [];
    if (canEdit) {
      actions.push(
        {
          id: "activate",
          label: t("admin.categoriesDataTable.bulkActions.setActive"),
          icon: <CheckCircle2 className="h-4 w-4" />,
          variant: "outline",
          onClick: (items) => handleBulkStatusUpdate(items, true),
        },
        {
          id: "deactivate",
          label: t("admin.categoriesDataTable.bulkActions.setInactive"),
          icon: <CircleOff className="h-4 w-4" />,
          variant: "outline",
          onClick: (items) => handleBulkStatusUpdate(items, false),
        },
      );
    }
    if (canDelete) {
      actions.push({
        id: "delete",
        label: t("admin.categoriesDataTable.bulkActions.delete"),
        icon: <Trash2 className="h-4 w-4" />,
        variant: "destructive",
        onClick: handleBulkDelete,
      });
    }
    return actions;
  }, [canDelete, canEdit, handleBulkDelete, handleBulkStatusUpdate, t]);

  const rowActions = useCallback(
    (row: TreeCategory): DataTableAction[] => {
      const actions: DataTableAction[] = [];
      if (canEdit) {
        actions.push({
          id: "edit",
          label: t("admin.categoriesDataTable.rowActions.edit"),
          icon: <Pencil className="h-4 w-4" />,
          href: editHref(row._id),
          next: true,
        });
      }
      if (canDelete) {
        actions.push({
          id: "delete",
          label: t("admin.categoriesDataTable.rowActions.delete"),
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
          onImported={refresh}
          title={tSafe("catalog.categories.importExport.title", "Import categories")}
          description={tSafe("catalog.categories.importExport.description", "Add or update categories from a CSV file. Only the name column is required.")}
          rules={[
            tSafe(
              "catalog.categories.importExport.ruleMatch",
              "A row updates the category with its id, else its slug, else the same name under the same parent; otherwise it creates one.",
            ),
            tSafe(
              "catalog.categories.importExport.ruleParent",
              "Write the parent as its name, slug or full path such as Food > Snacks. A new parent can be listed in the same file, before or after its subcategories. An empty parent leaves a category where it is.",
            ),
          ]}
          columns={CATEGORY_IMPORT_COLUMNS}
          sample={{ filename: "categories-sample.csv", rows: categorySampleRows() }}
        />
      ) : null}
      <DataTable
        data={paginatedCategories}
        columns={columns}
        keyField="_id"
        isLoading={isRefreshing}
        loadingMode="rows"
        title={tableHeader.title}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        actions={tableHeader.actions}
        selectable={bulkActions.length > 0}
        selectedItems={selectedCategories}
        onSelectionChange={setSelectedCategories}
        bulkActions={bulkActions}
        searchable
        searchPlaceholder={t("admin.categoriesDataTable.searchPlaceholder")}
        searchValue={searchValue}
        onSearchChange={handleSearch}
        toolbarActions={tableHeader.toolbarActions}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        sortColumn={sortColumn}
        sortDirection={sortDirection}
        onSortChange={handleSortChange}
        pagination={tablePagination}
        onPageChange={handlePageChange}
        onPageSizeChange={handlePageSizeChange}
        rowActions={hasRowActions ? rowActions : undefined}
        rowActionsHeader={t("admin.categoriesDataTable.rowActionsHeader")}
        onRowClick={canEdit ? (row) => router.push(editHref(row._id)) : undefined}
        emptyMessage={t("admin.categoriesDataTable.empty")}
        emptyIcon={<FolderTree className="h-8 w-8" />}
      />
    </>
  );
}
