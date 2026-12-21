"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Ruler } from "@/components/icons/i/ruler";
import { Trash2 } from "@/components/icons/i/trash-2";
import {
  DataTable,
  NumberCell,
  StatusCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableTab,
} from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { decimalsExample } from "./unit-format";
import { UnitDialog } from "./unit-dialog";
import type { UnitItem } from "./types";

type StatusTab = "all" | "active" | "inactive";
type SortColumn = "name" | "decimals" | "products";

/**
 * Products → Units: the units of measure a product is sold and bought in
 * (piece, kg, litre), each with how many decimals a quantity may carry. One
 * list in the catalogue's table look, one dialog for add and edit. The server
 * refuses what would break stock already counted (fewer decimals, deleting a
 * unit in use); its sentence is what the toast shows.
 */
export function UnitsManager(props: {
  /** Rows read by the page; null when that read failed and the list loads here. */
  initialUnits: UnitItem[] | null;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const { canCreate, canEdit, canDelete } = props;
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const [units, setUnits] = useState<UnitItem[]>(props.initialUnits ?? []);
  const [isLoading, setIsLoading] = useState(props.initialUnits === null);
  const [tab, setTab] = useState<StatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ column: SortColumn; direction: "asc" | "desc" }>({
    column: "name",
    direction: "asc",
  });
  // `key` remounts the dialog per opening, so each starts from its unit.
  const [dialog, setDialog] = useState<{ key: number; unit: UnitItem | null } | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await apiClient.get<{ units: UnitItem[] }>("/api/units");
      setUnits(data.units);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.units.loadFailed", "The units could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    // The page's rows are read once; later changes come from this screen.
    if (props.initialUnits !== null) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openEditor = useCallback(
    (unit: UnitItem | null) => setDialog({ key: Date.now(), unit }),
    [],
  );

  const handleSaved = (saved: UnitItem) => {
    setUnits((current) =>
      current.some((row) => row._id === saved._id)
        ? current.map((row) => (row._id === saved._id ? saved : row))
        : [...current, saved],
    );
    setDialog(null);
  };

  const handleDelete = useCallback(
    async (unit: UnitItem) => {
      const confirmed = await confirm({
        title: tSafe("catalog.units.deleteTitle", "Delete unit"),
        description:
          unit.productCount > 0
            ? tSafe(
                "catalog.units.deleteInUse",
                "\"{name}\" is used by products ({count}). A unit in use cannot be deleted; switch it off instead, or move those products to another unit first.",
                { count: unit.productCount, name: unit.name },
              )
            : tSafe("catalog.units.deleteConfirm", "Delete \"{name}\"? This cannot be undone.", { name: unit.name }),
        confirmText: tSafe("common.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/units/${unit._id}`);
        setUnits((current) => current.filter((row) => row._id !== unit._id));
        toast.success(tSafe("catalog.units.deleted", "Unit deleted"));
      } catch (error) {
        // A 409 says why (products use it); show the server's sentence.
        toast.error(describeApiError(error, tSafe("catalog.units.deleteFailed", "The unit was not deleted")));
      }
    },
    [confirm, tSafe],
  );

  const counts = useMemo(
    () => ({
      all: units.length,
      active: units.filter((unit) => unit.isActive).length,
      inactive: units.filter((unit) => !unit.isActive).length,
    }),
    [units],
  );

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = units.filter((unit) => {
      if (tab === "active" && !unit.isActive) return false;
      if (tab === "inactive" && unit.isActive) return false;
      if (!query) return true;
      return unit.name.toLowerCase().includes(query) || unit.symbol.toLowerCase().includes(query);
    });
    const factor = sort.direction === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sort.column === "decimals") return (a.decimals - b.decimals) * factor;
      if (sort.column === "products") return (a.productCount - b.productCount) * factor;
      return a.name.localeCompare(b.name, locale) * factor;
    });
  }, [units, tab, search, sort, locale]);

  const statusMap = useMemo(
    () => ({
      active: { label: tSafe("catalog.units.statusActive", "Active"), variant: "default" as const },
      inactive: { label: tSafe("catalog.units.statusInactive", "Inactive"), variant: "outline" as const },
    }),
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<UnitItem>[]>(
    () => [
      {
        id: "name",
        header: tSafe("catalog.units.columns.name", "Unit"),
        sortable: true,
        cell: (row) => <span className="font-medium">{row.name}</span>,
        className: "min-w-[180px]",
      },
      {
        id: "symbol",
        header: tSafe("catalog.units.columns.symbol", "Symbol"),
        cell: (row) => <span className="font-mono text-small">{row.symbol}</span>,
        className: "w-[110px]",
      },
      {
        id: "decimals",
        header: tSafe("catalog.units.columns.decimals", "Quantities look like"),
        sortable: true,
        cell: (row) => (
          <div className="flex flex-col">
            <span className="font-mono text-small tabular-nums">
              {decimalsExample(row.decimals, locale)} {row.symbol}
            </span>
            <span className="text-caption text-ink-3">
              {row.decimals === 0
                ? tSafe("catalog.units.wholeNumbers", "Whole numbers")
                : tSafe("catalog.units.decimalsCount", "Decimals: {count}", { count: row.decimals })}
            </span>
          </div>
        ),
        className: "w-[180px]",
      },
      {
        id: "products",
        header: tSafe("catalog.units.columns.products", "Products"),
        sortable: true,
        cell: (row) => <NumberCell value={row.productCount} />,
        className: "w-[100px]",
      },
      {
        id: "status",
        header: tSafe("common.status", "Status"),
        cell: (row) => <StatusCell status={row.isActive ? "active" : "inactive"} statusMap={statusMap} />,
        className: "w-[110px]",
        role: "status",
      },
    ],
    [locale, statusMap, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: tSafe("common.all", "All"), count: counts.all },
      { id: "active", label: tSafe("catalog.units.statusActive", "Active"), count: counts.active },
      { id: "inactive", label: tSafe("catalog.units.statusInactive", "Inactive"), count: counts.inactive },
    ],
    [counts, tSafe],
  );

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("catalog.units.title", "Units"),
        addAction: canCreate
          ? {
              id: "add",
              label: tSafe("catalog.units.add", "Add unit"),
              icon: <Plus className="h-4 w-4" />,
              variant: "default",
              onClick: () => openEditor(null),
            }
          : undefined,
      }),
    [canCreate, openEditor, tSafe],
  );

  const rowActions = useCallback(
    (row: UnitItem): DataTableAction[] => [
      ...(canEdit
        ? [
            {
              id: "edit",
              label: tSafe("common.edit", "Edit"),
              icon: <Pencil className="h-4 w-4" />,
              onClick: () => openEditor(row),
              next: true,
            },
          ]
        : []),
      ...(canDelete
        ? [
            {
              id: "delete",
              label: tSafe("common.delete", "Delete"),
              icon: <Trash2 className="h-4 w-4" />,
              variant: "destructive" as const,
              onClick: () => void handleDelete(row),
            },
          ]
        : []),
    ],
    [canDelete, canEdit, handleDelete, openEditor, tSafe],
  );

  return (
    <>
      <DataTable
        data={rows}
        columns={columns}
        keyField="_id"
        isLoading={isLoading}
        loadingMode="rows"
        title={tableHeader.title}
        // B1: one line under the title; the long rule is in the unit's own dialog.
        description={tSafe("catalog.units.decimalsLine", "Decimals set how finely a quantity can be sold: 0 for pieces, 3 for kilograms.")}
        tabs={tabs}
        activeTab={tab}
        onTabChange={(next) => setTab(next as StatusTab)}
        actions={tableHeader.actions}
        searchable
        searchPlaceholder={tSafe("catalog.units.search", "Search units…")}
        searchValue={search}
        searchDebounceMs={150}
        onSearchChange={setSearch}
        toolbarActions={tableHeader.toolbarActions}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        sortColumn={sort.column}
        sortDirection={sort.direction}
        onSortChange={(column, direction) =>
          setSort({ column: (["name", "decimals", "products"].includes(column) ? column : "name") as SortColumn, direction })
        }
        rowActions={canEdit || canDelete ? rowActions : undefined}
        rowActionsHeader={tSafe("common.actions", "Actions")}
        onRowClick={canEdit ? (row) => openEditor(row) : undefined}
        emptyMessage={
          search.trim() || tab !== "all"
            ? tSafe("catalog.units.noMatches", "No units match")
            : tSafe("catalog.units.empty", "No units yet")
        }
        emptyDescription={
          search.trim() || tab !== "all"
            ? undefined
            : tSafe("catalog.units.emptyHint", "Add the units you sell in, like Piece, Kilogram or Litre.")
        }
        emptyIcon={<Ruler className="h-8 w-8" />}
      />

      {dialog ? (
        <UnitDialog
          key={dialog.key}
          open
          unit={dialog.unit}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          onSaved={handleSaved}
        />
      ) : null}
    </>
  );
}
