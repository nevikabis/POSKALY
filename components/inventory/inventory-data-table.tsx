"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { History } from "@/components/icons/i/history";
import { MapPin } from "@/components/icons/i/map-pin";
import { Target } from "@/components/icons/i/target";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import {
  DataTable,
  ProductCell,
  TextCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { InventorySaveBar } from "@/components/inventory/inventory-save-bar";
import { ReorderPointDialog, type ReorderTarget } from "@/components/inventory/reorder-point-dialog";
import { BinDialog, type BinTarget } from "@/components/inventory/bin-dialog";
import { StockStatusBadge, useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { mayHaveSaved, useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { quantityDelta, roundToDecimals } from "@/lib/inventory/stock-edit";
import type { InventoryLocationOption, InventoryRow } from "@/lib/inventory/inventory-list";
import { useCurrency } from "@/providers/currency-provider";

interface InventoryDataTableProps {
  /** Rows for the current query string, fetched by the page. */
  data: InventoryRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** The branches the viewer may see, for the branch filter. */
  locations: InventoryLocationOption[];
  can: { adjust: boolean; viewCost: boolean; openProduct: boolean };
}

const FILTER_IDS = ["location", "barcodeStatus"];

/**
 * The inventory list (main-app's inventory table on `StockLevel`): one row per
 * sellable item, the units on hand at the chosen branch or across all of them.
 * With a branch chosen and `inventory.adjust`, the Available column is
 * editable; a save sends the *changes* as one adjustment (a sale that landed
 * since the page loaded is kept) and the ledger records them.
 */
export function InventoryDataTable({ data, pagination, locations, can }: InventoryDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const formatQuantity = useFormatQuantity();

  const [isSaving, setIsSaving] = useState(false);
  // Unsaved edits: the figure each edited row now asks for.
  const [pending, setPending] = useState<Map<string, number>>(new Map());
  const [reorderTarget, setReorderTarget] = useState<ReorderTarget | null>(null);
  const [binTarget, setBinTarget] = useState<BinTarget | null>(null);
  const saveKey = useRequestKey("inventory");

  const list = useListNavigation<InventoryRow>({
    items: data,
    pagination,
    tabParam: "stockLevel",
    filterIds: FILTER_IDS,
    defaultSortBy: "productName",
    defaultSortOrder: "asc",
    defaultPageSize: 50,
  });

  const selectedLocationId = list.filters.location && list.filters.location !== "all" ? list.filters.location : undefined;
  const editable = can.adjust && Boolean(selectedLocationId);
  const fetchedRows = useMemo(() => new Map(list.items.map((row) => [row.id, row])), [list.items]);

  const setTarget = useCallback(
    (row: InventoryRow, value: number) => {
      const fetched = fetchedRows.get(row.id) ?? row;
      const target = roundToDecimals(value, fetched.unit?.decimals ?? 0);
      setPending((previous) => {
        const next = new Map(previous);
        // Typing the figure back to what it was leaves nothing to save.
        if (quantityDelta(fetched.available, target) === 0) next.delete(row.id);
        else next.set(row.id, target);
        return next;
      });
    },
    [fetchedRows],
  );

  const discard = useCallback(() => {
    setPending(new Map());
    saveKey.reset();
    list.refetch();
  }, [list, saveKey]);

  const save = useCallback(async () => {
    if (pending.size === 0 || !selectedLocationId) return;
    setIsSaving(true);
    try {
      const lines = [...pending.entries()].flatMap(([id, target]) => {
        const row = fetchedRows.get(id);
        if (!row) return [];
        const delta = quantityDelta(row.available, target);
        return delta === 0 ? [] : [{ productId: row.productId, variantId: row.variantId, qtyChange: delta }];
      });
      if (lines.length > 0) {
        const { adjustment } = await apiClient.post<{ adjustment: { status: string } }>(
          "/api/inventory/adjustments",
          { locationId: selectedLocationId, reason: "correction", origin: "inventory_screen", lines },
          { headers: { "Idempotency-Key": saveKey.current() } },
        );
        toast.success(
          adjustment.status === "pending"
            ? tSafe("inventory.list.sentForApproval", "Sent for approval; stock changes once it is approved")
            : tSafe("inventory.list.updated", "Stock updated"),
        );
      }
      saveKey.settle();
      setPending(new Map());
      list.refetch();
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.list.updateFailed", "The stock was not updated")),
      );
      // A dropped line keeps the key, so Save again is answered with the first try and the stock moves once.
      saveKey.settle(error);
    } finally {
      setIsSaving(false);
    }
  }, [fetchedRows, list, pending, saveKey, selectedLocationId, t, tSafe]);

  // G5: the file is the server's, for the list's own filters and sort — every row, not the page on
  // screen — with each cell kept as text a spreadsheet will not run (lib/inventory/inventory-export.ts);
  // or the list printed, as every list offers (2026-10-27).
  const exportAction = useListExportAction("/api/inventory/export");

  const displayRows = useMemo(
    () => list.items.map((row) => (pending.has(row.id) ? { ...row, available: pending.get(row.id) as number } : row)),
    [list.items, pending],
  );

  const columns = useMemo<DataTableColumn<InventoryRow>[]>(
    () => [
      {
        id: "productName",
        header: tSafe("inventory.list.product", "Product"),
        sortable: true,
        cell: (row) => (
          <div className="min-w-0">
            <ProductCell
              image={row.productImage}
              title={row.productName}
              subtitle={row.variantName || undefined}
              href={can.openProduct ? `/products/${row.productId}/edit` : undefined}
            />
            {/* The status column is hidden on a phone: it rides under the name. */}
            <div className="mt-1 ps-[3.25rem] md:hidden">
              <StockStatusBadge status={row.status} />
            </div>
          </div>
        ),
        className: "w-full min-w-[11rem] max-w-0",
        // POS-107 1fix: a phone gives the name the whole first line (two for a long one); the quantity and the state stand under it.
        phone: "title",
        phoneWide: true,
      },
      {
        id: "sku",
        header: tSafe("inventory.list.sku", "SKU"),
        sortable: true,
        cell: (row) => <TextCell value={row.sku} truncate maxWidth="160px" className="font-mono text-sm" />,
        className: "w-[180px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
      // Where it sits: a bin belongs to one branch, so it shows with a branch chosen.
      ...(selectedLocationId
        ? [
            {
              id: "bin",
              header: tSafe("inventory.bin.column", "Bin"),
              sortable: true,
              cell: (row: InventoryRow) => <TextCell value={row.bin || "—"} truncate maxWidth="120px" className={row.bin ? "font-mono text-sm" : "text-muted-foreground"} />,
              className: "w-[130px] hidden lg:table-cell",
              headerClassName: "hidden lg:table-cell",
              // B4: a branch with no bin set anywhere on the page has nothing to show here.
              hideWhenEmpty: (row: InventoryRow) => !row.bin,
            } satisfies DataTableColumn<InventoryRow>,
          ]
        : []),
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <StockStatusBadge status={row.status} look="cell" />,
        className: "w-[130px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        role: "status",
        phone: "endSub",
      },
      {
        id: "available",
        header: tSafe("inventory.list.available", "Available"),
        sortable: true,
        cell: (row) => {
          const changed = pending.has(row.id);
          return editable ? (
            <div className="flex items-center justify-center gap-1.5">
              <NumberInput
                min={0}
                step={row.unit && row.unit.decimals > 0 ? 1 / 10 ** row.unit.decimals : 1}
                value={row.available < 0 && !changed ? 0 : row.available}
                whenEmpty={0}
                onValueChange={(next) => setTarget(row, next ?? 0)}
                aria-label={tSafe("inventory.list.availableOf", "Available: {name}", { name: row.productName })}
                className={`h-8 w-20 text-center sm:w-24 ${changed ? "border-status-warning" : ""}`}
              />
              {row.unit ? <span className="hidden text-xs text-muted-foreground sm:inline">{row.unit.symbol}</span> : null}
            </div>
          ) : (
            <span className={row.available < 0 ? "font-medium text-status-danger-ink" : "font-medium"}>
              {formatQuantity(row.available)}
              {row.unit ? <span className="ms-1 text-xs font-normal text-muted-foreground">{row.unit.symbol}</span> : null}
              {/* G5: still on the shelf, but a transfer ready to ship has promised it away. */}
              {row.committed > 0 ? (
                <span className="block text-xs font-normal text-status-warning-ink max-sm:hidden">
                  {tSafe("inventory.list.committedHint", "{count} promised to transfers", { count: formatQuantity(row.committed) })}
                </span>
              ) : null}
            </span>
          );
        },
        className: "text-center w-[110px] sm:w-[170px]",
        headerClassName: "text-center",
        phone: "sub",
      },
      {
        id: "branches",
        header: tSafe("inventory.list.byBranch", "By branch"),
        cell: (row) =>
          row.locations.length > 1 && !selectedLocationId ? (
            <span className="text-xs text-muted-foreground">
              {row.locations.map((entry) => `${entry.locationName} ${formatQuantity(entry.onHand)}`).join(" · ")}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        className: "w-[220px] hidden min-[1500px]:table-cell",
        headerClassName: "hidden min-[1500px]:table-cell",
        hideWhenEmpty: (row) => row.locations.length <= 1 || Boolean(selectedLocationId),
      },
      {
        id: "incoming",
        header: tSafe("inventory.list.incoming", "Incoming"),
        cell: (row) => (
          <TextCell
            value={row.incoming ? formatQuantity(row.incoming) : 0}
            className={row.incoming ? "text-center font-medium text-status-info-ink" : "text-center text-muted-foreground"}
          />
        ),
        className: "text-center w-[100px] hidden 2xl:table-cell",
        headerClassName: "text-center hidden 2xl:table-cell",
        hideWhenEmpty: (row) => !row.incoming,
      },
      {
        id: "committed",
        header: tSafe("inventory.list.committed", "Committed"),
        cell: (row) => (
          <TextCell
            value={row.committed ? formatQuantity(row.committed) : 0}
            className={row.committed ? "text-center font-medium text-status-warning-ink" : "text-center text-muted-foreground"}
          />
        ),
        className: "text-center w-[100px] hidden 2xl:table-cell",
        headerClassName: "text-center hidden 2xl:table-cell",
        hideWhenEmpty: (row) => !row.committed,
      },
      ...(can.viewCost
        ? [
            {
              id: "value",
              header: tSafe("inventory.list.value", "Value"),
              cell: (row: InventoryRow) => (
                <TextCell value={row.value !== undefined ? formatPrice(row.value) : null} className="text-end tabular-nums" />
              ),
              className: "text-end w-[130px] hidden lg:table-cell",
              headerClassName: "text-end hidden lg:table-cell",
              role: "money",
            } satisfies DataTableColumn<InventoryRow>,
          ]
        : []),
    ],
    [can.openProduct, can.viewCost, editable, formatPrice, formatQuantity, pending, selectedLocationId, setTarget, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "in", label: t("common.inStock") },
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
      {
        id: "barcodeStatus",
        label: tSafe("inventory.list.barcode", "Barcode"),
        type: "select",
        options: [
          { label: t("common.all"), value: "all" },
          { label: tSafe("inventory.list.withBarcode", "Has barcode"), value: "withBarcode" },
          { label: tSafe("inventory.list.withoutBarcode", "Missing barcode"), value: "withoutBarcode" },
        ],
      },
    ],
    [locations, t, tSafe],
  );

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("inventory.list.title", "Stock"),
        importExportAction: exportAction,
      }),
    [exportAction, t, tSafe],
  );

  const rowActions = useCallback(
    (row: InventoryRow): DataTableAction[] => [
      {
        id: "movements",
        label: tSafe("inventory.list.viewMovements", "View movements"),
        icon: <History className="h-4 w-4" />,
        onClick: () =>
          router.push(`/inventory/movements?productId=${row.productId}${row.variantId ? `&variantId=${row.variantId}` : ""}`),
      },
      ...(can.adjust && selectedLocationId
        ? [
            {
              id: "reorder",
              label: tSafe("inventory.list.setReorderPoint", "Set reorder point"),
              icon: <Target className="h-4 w-4" />,
              onClick: () =>
                setReorderTarget({
                  productId: row.productId,
                  variantId: row.variantId,
                  locationId: selectedLocationId,
                  name: row.variantName ? `${row.productName} / ${row.variantName}` : row.productName,
                  current: row.reorderPoint,
                }),
            } satisfies DataTableAction,
            {
              id: "bin",
              label: tSafe("inventory.bin.set", "Set bin location"),
              icon: <MapPin className="h-4 w-4" />,
              onClick: () =>
                setBinTarget({
                  productId: row.productId,
                  variantId: row.variantId,
                  locationId: selectedLocationId,
                  name: row.variantName ? `${row.productName} / ${row.variantName}` : row.productName,
                  current: row.bin ?? "",
                }),
            } satisfies DataTableAction,
          ]
        : []),
    ],
    [can.adjust, router, selectedLocationId, tSafe],
  );

  return (
    <div className="space-y-4">
      <DataTable
        data={displayRows}
        columns={columns}
        keyField="id"
        isLoading={list.isLoading}
        loadingMode="rows"
        title={tableHeader.title}
        description={can.adjust && !selectedLocationId ? tSafe("inventory.list.pickBranchToEdit", "Choose a branch to edit its stock here, or use Adjustments for several at once.") : undefined}
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        actions={tableHeader.actions}
        searchable
        searchPlaceholder={tSafe("inventory.list.search", "Search items…")}
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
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
        rowActions={rowActions}
        rowActionsHeader={t("common.actions")}
        rowActionsVariant="dropdown"
        emptyMessage={tSafe("inventory.list.empty", "No inventory items found")}
      />

      <BinDialog
        target={binTarget}
        onOpenChange={(open) => {
          if (!open) setBinTarget(null);
        }}
        onSaved={list.refetch}
      />

      <ReorderPointDialog
        target={reorderTarget}
        onOpenChange={(open) => {
          if (!open) setReorderTarget(null);
        }}
        onSaved={list.refetch}
      />

      <InventorySaveBar open={pending.size > 0 && editable} count={pending.size} isSaving={isSaving} onDiscard={discard} onSave={() => void save()} />
    </div>
  );
}
