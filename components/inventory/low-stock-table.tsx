"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { History } from "@/components/icons/i/history";
import { Target } from "@/components/icons/i/target";
import {
  DataTable,
  TextCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { ReorderPointDialog, type ReorderTarget } from "@/components/inventory/reorder-point-dialog";
import { StockStatusBadge, useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { mayHaveSaved, useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LowStockRow } from "@/lib/inventory/low-stock-list";
import type { LowStockOrdersResult } from "@/lib/inventory/low-stock-orders";

interface LowStockTableProps {
  data: LowStockRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  locations: Array<{ _id: string; name: string }>;
  /** `order`: `purchasing.create`, so the shortfall may be drafted as purchase orders. */
  can: { adjust: boolean; order: boolean };
}

const rowKey = (row: LowStockRow) => `${row.productId}-${row.variantId ?? "main"}-${row.locationId}`;

/** Inventory → Low stock: what sits at or below its reorder point, branch by branch, worst first. */
export function LowStockTable({ data, pagination, locations, can }: LowStockTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { confirm } = useConfirmation();
  const [reorderTarget, setReorderTarget] = useState<ReorderTarget | null>(null);
  const [drafting, setDrafting] = useState(false);
  const draftKey = useRequestKey("low-stock-order");

  const rows = useMemo(() => data.map((row) => ({ ...row, id: rowKey(row) })), [data]);
  const list = useListNavigation<LowStockRow & { id: string }>({
    items: rows,
    pagination,
    tabParam: "status",
    filterIds: ["location"],
    defaultPageSize: 30,
  });
  const status = list.activeTab !== "all" ? list.activeTab : undefined;

  const nameOf = (row: LowStockRow) => (row.variantName ? `${row.productName} / ${row.variantName}` : row.productName);

  const columns = useMemo<DataTableColumn<LowStockRow & { id: string }>[]>(
    () => [
      {
        id: "product",
        header: tSafe("inventory.list.product", "Product"),
        cell: (row) => (
          <div className="min-w-0">
            <p className="truncate font-medium">{nameOf(row)}</p>
            {row.sku ? <p className="truncate font-mono text-xs text-muted-foreground">{row.sku}</p> : null}
          </div>
        ),
        className: "w-full min-w-[11rem] max-w-0",
      },
      { id: "location", header: tSafe("inventory.list.branch", "Branch"), cell: (row) => <TextCell value={row.locationName} />, className: "w-[170px]" },
      {
        id: "onHand",
        header: tSafe("inventory.list.available", "Available"),
        cell: (row) => (
          <span className={row.onHand <= 0 ? "font-semibold text-status-danger-ink" : "font-medium text-status-warning-ink"}>
            {formatQuantity(row.onHand)}
          </span>
        ),
        className: "w-[110px] text-end",
        headerClassName: "text-end",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <StockStatusBadge status={row.status} look="cell" />,
        className: "w-[120px] hidden sm:table-cell",
        headerClassName: "hidden sm:table-cell",
        role: "status",
      },
      {
        id: "reorderPoint",
        header: tSafe("inventory.lowStock.reorderPoint", "Reorder point"),
        cell: (row) => <TextCell value={formatQuantity(row.reorderPoint)} className="text-end" />,
        className: "w-[130px] text-end hidden sm:table-cell",
        headerClassName: "text-end hidden sm:table-cell",
      },
      {
        id: "shortfall",
        header: tSafe("inventory.lowStock.shortfall", "Short by"),
        cell: (row) => <TextCell value={row.shortfall > 0 ? formatQuantity(row.shortfall) : "—"} className="text-end" />,
        className: "w-[110px] text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "incoming",
        header: tSafe("inventory.list.incoming", "Incoming"),
        cell: (row) => <TextCell value={row.incoming > 0 ? formatQuantity(row.incoming) : "—"} className="text-end" />,
        className: "w-[110px] text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "toOrder",
        header: tSafe("inventory.lowStock.toOrder", "To order"),
        cell: (row) => <TextCell value={row.toOrder > 0 ? formatQuantity(row.toOrder) : "—"} className="text-end font-medium" />,
        className: "w-[110px] text-end",
        headerClassName: "text-end",
      },
    ],
    [formatQuantity, t, tSafe],
  );

  // G10: one draft purchase order per supplier and branch for what the list's filters leave to order.
  const draftOrders = useCallback(async () => {
    const confirmed = await confirm({
      title: tSafe("inventory.lowStock.draftTitle", "Draft purchase orders?"),
      description: tSafe(
        "inventory.lowStock.draftDescription",
        "One draft per supplier and branch, for what is left to order of every item on this list whose product has a default supplier. Nothing is sent: check and send them in Purchasing.",
      ),
      confirmText: tSafe("inventory.lowStock.draftOrders", "Draft purchase orders"),
      cancelText: t("common.cancel"),
    });
    if (!confirmed) return;
    setDrafting(true);
    try {
      const location = list.filters.location && list.filters.location !== "all" ? list.filters.location : undefined;
      const result = await apiClient.post<LowStockOrdersResult>(
        "/api/inventory/low-stock/order",
        { ...(location ? { location } : {}), ...(status ? { status } : {}), ...(list.search.trim() ? { search: list.search.trim() } : {}) },
        { headers: { "Idempotency-Key": draftKey.current() } },
      );
      draftKey.settle();
      if (result.orders.length > 0) {
        toast.success(tSafe("inventory.lowStock.drafted", "Draft purchase orders created: {count}", { count: result.orders.length }));
      } else if (result.failed.length === 0) {
        toast.info(tSafe("inventory.lowStock.nothingToOrder", "Nothing to order: what is on its way covers every item, or none has a default supplier."));
      }
      if (result.onDrafts > 0) {
        toast.info(tSafe("inventory.lowStock.onDrafts", "Items already on a draft purchase order were left out: {count}", { count: result.onDrafts }));
      }
      if (result.withoutSupplier > 0) {
        toast.info(tSafe("inventory.lowStock.withoutSupplier", "Items without a default supplier were left out: {count}", { count: result.withoutSupplier }));
      }
      for (const failure of result.failed) {
        toast.error(
          tSafe("inventory.lowStock.draftRefused", "{supplier} at {branch}: {reason}", {
            supplier: failure.supplierName,
            branch: failure.locationName,
            reason: failure.reason,
          }),
        );
      }
      if (result.orders.length > 0) router.push("/purchases/orders");
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.lowStock.draftFailed", "The purchase orders were not drafted")),
      );
      draftKey.settle(error);
    } finally {
      setDrafting(false);
    }
  }, [confirm, draftKey, list.filters.location, list.search, router, status, t, tSafe]);

  // The same filters as the inventory list's (lib/inventory/stock-status.ts), less In stock.
  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "low", label: tSafe("inventory.status.low", "Low stock") },
      { id: "out", label: tSafe("inventory.status.out", "Out of stock") },
      { id: "negative", label: tSafe("inventory.status.negative", "Below zero") },
    ],
    [t, tSafe],
  );

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "location",
        label: tSafe("inventory.list.branch", "Branch"),
        type: "select",
        options: [
          { label: tSafe("inventory.list.allBranches", "All branches"), value: "all" },
          ...locations.map((location) => ({ label: location.name, value: location._id })),
        ],
      },
    ],
    [locations, tSafe],
  );

  const exportAction = useListExportAction("/api/inventory/low-stock");
  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("inventory.lowStock.title", "Low stock"),
        importExportAction: exportAction,
        addAction: can.order
          ? {
              id: "draft-orders",
              label: tSafe("inventory.lowStock.draftOrders", "Draft purchase orders"),
              icon: <ClipboardList className="h-4 w-4" />,
              disabled: drafting || list.items.length === 0,
              onClick: () => void draftOrders(),
            }
          : undefined,
      }),
    [exportAction, can.order, draftOrders, drafting, list.items.length, tSafe],
  );

  const rowActions = useCallback(
    (row: LowStockRow & { id: string }): DataTableAction[] => [
      {
        id: "movements",
        next: true,
        label: tSafe("inventory.list.viewMovements", "View movements"),
        icon: <History className="h-4 w-4" />,
        onClick: () =>
          router.push(`/inventory/movements?productId=${row.productId}${row.variantId ? `&variantId=${row.variantId}` : ""}&location=${row.locationId}`),
      },
      ...(can.adjust
        ? [
            {
              id: "reorder",
              label: tSafe("inventory.list.setReorderPoint", "Set reorder point"),
              icon: <Target className="h-4 w-4" />,
              onClick: () =>
                setReorderTarget({
                  productId: row.productId,
                  variantId: row.variantId,
                  locationId: row.locationId,
                  name: nameOf(row),
                  current: row.reorderPoint,
                }),
            } satisfies DataTableAction,
          ]
        : []),
    ],
    [can.adjust, router, tSafe],
  );

  return (
    <>
      <DataTable
        data={list.items}
        columns={columns}
        keyField="id"
        isLoading={list.isLoading}
        loadingMode="rows"
        title={tableHeader.title}
        actions={tableHeader.actions}
        toolbarActions={tableHeader.toolbarActions}
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        searchable
        searchPlaceholder={tSafe("inventory.list.search", "Search items…")}
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        rowActions={rowActions}
        rowActionsHeader={t("common.actions")}
        rowActionsVariant="dropdown"
        emptyMessage={tSafe("inventory.lowStock.empty", "Nothing is running low")}
      />
      <ReorderPointDialog
        target={reorderTarget}
        onOpenChange={(open) => {
          if (!open) setReorderTarget(null);
        }}
        onSaved={list.refetch}
      />
    </>
  );
}
