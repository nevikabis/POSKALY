"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { isRowOwnClick, openInNewTab, wantsNewTab } from "@/lib/row-click";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { List } from "@/components/icons/i/list";
import { Package } from "@/components/icons/i/package";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { startNavigationProgress } from "@/components/layout/navigation-progress";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { DataTableHeader } from "./data-table-header";
import { DataTableToolbar } from "./data-table-toolbar";
import { DataTablePagination } from "./data-table-pagination";
import { DataTableRowActions } from "./data-table-row-actions";
import { DataTableBulkBar } from "./bulk-bar";
import { isCursorPagination, type DataTableAction, type DataTableColumn, type DataTableColumnsMenu, type DataTableProps } from "./types";
import { isEmptyOnPage, orderColumns, phoneCellMarks } from "./column-layout";
import { ColumnIcon } from "./column-icon";
import { EmptyState } from "../../common/empty-state";
import { TableScrollFrame, phoneShowsColumn } from "../table-scroll-frame";

/**
 * What someone changed in a table's Columns menu, against each column's own
 * default: kept apart so a column added later still starts as it was made to.
 */
interface ColumnChoice {
  hidden: string[];
  shown: string[];
}

const NO_CHOICE: ColumnChoice = { hidden: [], shown: [] };

const columnsStorageKey = (key: string) => `posify.columns.${key}`;

/**
 * TABLES (owner, 26 Nov; refs table-17 to table-20): the header band on Muted with its labels in Ink 2 over a strong
 * line, so the head reads apart from the rows; the rows keep their hairlines.
 */
const HEAD_ROW = "border-b border-border-strong bg-muted hover:bg-muted";
const HEAD_CELL = "text-caption font-medium text-ink-2";
/** A column's hairline on its end side (columnDividers). */
const DIVIDER = "border-e border-border";
/** A `sticky` column: held at the start edge over the columns that scroll under it, on the fills of the head and of a row. */
const STICKY_HEAD = "sticky start-0 z-[1] bg-muted";
/**
 * A sticky cell is opaque (the columns scroll under it), so it repeats the row's fills rather than inheriting them: the plain hover
 * (Subtle), the open-row hover (Muted at 60% over the card) and the chosen row's accent, which wins over a hover.
 */
const stickyCell = (opensRow: boolean) =>
  cn(
    "sticky start-0 z-[1] bg-card group-data-[state=selected]/row:bg-action-soft",
    opensRow
      ? "group-hover/row:bg-[color-mix(in_oklab,var(--muted)_60%,var(--card))] group-data-[state=selected]/row:group-hover/row:bg-action-soft"
      : "group-hover/row:bg-subtle group-data-[state=selected]/row:group-hover/row:bg-action-soft",
  );

/**
 * A row that opens something: the pointer, a hover that shows (Muted at 60%, where a plain row has Subtle), the focus
 * ring drawn inside the row, and the chosen row's accent fill kept under the pointer.
 */
const CLICKABLE_ROW =
  "cursor-pointer hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=selected]:hover:bg-action-soft";

type RowProps = ComponentProps<typeof TableRow>;

/**
 * A folded table (`column.phone`) is laid out again below sm by its marks, and a table whose `display` changes may lose its meaning
 * for a screen reader: its parts say what they are. A table that does not fold gets none of this.
 */
const FOLD_PARTS = {
  table: { role: "table", "data-phone-fold": "" },
  group: { role: "rowgroup" },
  row: { role: "row" },
  head: { role: "columnheader" },
  cell: { role: "cell" },
} as const;
/** The folded row's own ends: the tick box before the title, the ⋯ menu after the amount. */
const PHONE_TICK = { "data-phone": "tick" };
const PHONE_MENU = { "data-phone": "menu" };
const NO_PARTS: { [Part in keyof typeof FOLD_PARTS]?: undefined } = {};

/** Enter on the focused row itself (not on a button inside it). */
const isRowEnter = (event: KeyboardEvent<HTMLTableRowElement>) =>
  event.key === "Enter" && event.target === event.currentTarget && !event.nativeEvent.isComposing;

/**
 * A row whose whole surface opens its record page (`rowHref`). The app's router takes a plain click; ctrl, cmd,
 * shift or the middle button open a new tab, as a link would. Only these rows read the router, so a table without
 * `rowHref` needs no router at all.
 */
function LinkedRow({ href, className, ...props }: RowProps & { href: string }) {
  const router = useRouter();
  const prefetched = useRef(false);

  const open = (newTab: boolean) => {
    if (newTab) {
      openInNewTab(href);
      return;
    }
    startNavigationProgress();
    router.push(href);
  };

  return (
    <TableRow
      {...props}
      tabIndex={0}
      data-row-href={href}
      className={cn(CLICKABLE_ROW, className)}
      onClick={(event: MouseEvent<HTMLTableRowElement>) => {
        if (!isRowOwnClick(event)) return;
        open(wantsNewTab(event));
      }}
      onAuxClick={(event: MouseEvent<HTMLTableRowElement>) => {
        if (event.button !== 1 || !isRowOwnClick(event)) return;
        event.preventDefault();
        open(true);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLTableRowElement>) => {
        if (!isRowEnter(event)) return;
        event.preventDefault();
        open(event.ctrlKey || event.metaKey);
      }}
      // Prefetch on intent, as the kit's Link does.
      onMouseEnter={() => {
        if (prefetched.current || typeof router.prefetch !== "function") return;
        prefetched.current = true;
        try {
          router.prefetch(href);
        } catch {
          // A prefetch is a hint: the click still navigates.
        }
      }}
    />
  );
}

function readColumnChoice(key: string): ColumnChoice {
  // Browser storage may be blocked or cleared; the table then shows its defaults.
  try {
    const raw = window.localStorage.getItem(columnsStorageKey(key));
    if (!raw) return NO_CHOICE;
    const parsed = JSON.parse(raw) as Partial<ColumnChoice> | null;
    const ids = (value: unknown) =>
      Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
    return { hidden: ids(parsed?.hidden), shown: ids(parsed?.shown) };
  } catch {
    return NO_CHOICE;
  }
}

function writeColumnChoice(key: string, choice: ColumnChoice) {
  try {
    window.localStorage.setItem(columnsStorageKey(key), JSON.stringify(choice));
  } catch {
    // Not kept: it holds until the page is left.
  }
}

export function DataTable<T extends object>({
  data,
  columns,
  keyField,
  isLoading = false,
  loadingMode = "replace",
  loadingRows = 5,

  gridView,

  // Header
  title,
  titleCount,
  description,
  titleIcon,
  tabs,
  activeTab,
  onTabChange,
  actions,

  // Selection
  selectable = false,
  selectedItems = [],
  onSelectionChange,
  bulkActions,

  // Search & Filters
  searchable = false,
  searchPlaceholder,
  searchValue = "",
  searchDebounceMs = 400,
  onSearchChange,
  onSearchSubmit,
  filters,
  filterValues = {},
  onFilterChange,
  toolbarActions,
  toolbarLayout = "default",
  toolbarDensity,
  tabsVariant = "pills",
  filtersVariant = "chips",
  appearance = "default",
  stackedTopControls,
  showToolbarSortButton = true,
  columnsKey,

  // Pagination
  pagination,
  onPageChange,
  onCursorPageChange,
  onPageSizeChange,
  paginationLabels,
  toolbarLabels,

  // Sorting
  sortColumn,
  sortDirection,
  onSortChange,

  // Row actions
  onRowClick,
  rowHref,
  rowActions,
  rowActionsHeader,
  rowActionsVariant = "dropdown",

  // Empty state
  emptyMessage,
  emptyIcon,
  emptyDescription,
  emptyAction,

  // Customization
  className,
  dense = false,
  columnDividers = false,
  rowChevron = true,
  error,
}: DataTableProps<T>) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const tt = useCallback(
    (key: string, fallback: string) => {
      try {
        return t(key);
      } catch {
        return fallback;
      }
    },
    [t],
  );
  const selectAllLabel = tt("ui.dataTable.selectAll", "Select all");
  const getSelectRowLabel = useCallback(
    (rowKey: string) => {
      try {
        return t("ui.dataTable.selectRow", { key: rowKey });
      } catch {
        return `Select row ${rowKey}`;
      }
    },
    [t],
  );
  // The bulk bar's "3 selected", in the page's language once the key is there.
  const selectedLabel =
    typeof t.has === "function" && t.has("ui.dataTable.selectedCount")
    ? t("ui.dataTable.selectedCount", { count: selectedItems.length })
    : `${selectedItems.length} selected`;
  // The floating bar's ✕: its own words once the catalogue has them, else the common "Clear".
  const clearSelectionLabel =
    typeof t.has === "function" && t.has("ui.dataTable.clearSelection")
      ? t("ui.dataTable.clearSelection")
      : typeof t.has === "function" && t.has("common.clear")
        ? t("common.clear")
        : "Clear selection";
  const emptyText =
    emptyMessage ?? tt("ui.dataTable.noResults", "No results found");
  const resolvedToolbarDensity =
    toolbarDensity ?? (appearance === "commerce" ? "compact" : "default");

  // The Columns menu's choice, read after the first render so the server's
  // page and the browser's first one agree.
  const [columnChoice, setColumnChoice] = useState<ColumnChoice>(NO_CHOICE);
  // Q12: the list or grid look (gridView), remembered per browser; storage may be unavailable (private windows).
  const [view, setView] = useState<"list" | "grid">(gridView?.defaultView ?? "list");
  useEffect(() => {
    if (!gridView?.storageKey) return;
    try {
      const saved = window.localStorage.getItem(gridView.storageKey);
      if (saved === "list" || saved === "grid") setView(saved);
    } catch {
      // No storage: the default look stays.
    }
  }, [gridView?.storageKey]);
  const chooseView = useCallback(
    (next: "list" | "grid") => {
      setView(next);
      if (!gridView?.storageKey) return;
      try {
        window.localStorage.setItem(gridView.storageKey, next);
      } catch {
        // No storage: the choice lasts this visit.
      }
    },
    [gridView?.storageKey],
  );
  useEffect(() => {
    if (columnsKey) setColumnChoice(readColumnChoice(columnsKey));
  }, [columnsKey]);

  // The `hideWhenEmpty` columns that have held something, remembered while this table is on screen.
  const [seenFilled, setSeenFilled] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const filled = columns.filter((col) => col.hideWhenEmpty && data.length > 0 && !isEmptyOnPage(col, data) && !seenFilled.has(col.id));
    if (filled.length > 0) setSeenFilled(new Set([...seenFilled, ...filled.map((col) => col.id)]));
  }, [columns, data, seenFilled]);

  const isShown = useCallback(
    (col: DataTableColumn<T>) => {
      if (col.hidden) return false;
      if (col.hideable === false) return true;
      if (columnsKey) {
        if (columnChoice.hidden.includes(col.id)) return false;
        if (columnChoice.shown.includes(col.id)) return true;
        if (col.defaultHidden) return false;
      }
      // B4: a column the rows on this page all leave empty starts hidden (and stays in the Columns menu), unless it has
      // already shown something: paging must not make columns come and go.
      return !isEmptyOnPage(col, data) || seenFilled.has(col.id);
    },
    [columnChoice, columnsKey, data, seenFilled],
  );

  // Visible columns, money before the status and the status last (B4).
  const visibleColumns = useMemo(
    () => orderColumns(columns.filter(isShown)),
    [columns, isShown],
  );

  // POS-107 N5: below sm the rows fold to two lines once a column has a place there, whatever the Columns menu hides.
  const folds = columns.some((column) => column.phone && !column.hidden);
  const parts = folds ? FOLD_PARTS : NO_PARTS;
  const phoneMarks = useMemo(() => phoneCellMarks(visibleColumns), [visibleColumns]);

  // B4: each row's actions, read once. One of them may be the row's visible next step, which widens the column.
  const rowActionLists = useMemo<DataTableAction[][] | null>(
    () => (rowActions ? data.map((row) => rowActions(row)) : null),
    [data, rowActions],
  );
  const hasNextAction = rowActionLists?.some((list) => list.some((action) => action.next)) ?? false;
  // A row that opens its record carries a chevron at its end, in the actions column or on its own.
  const opensRow = Boolean(rowHref || onRowClick);
  const hasTrailing = Boolean(rowActions) || (opensRow && rowChevron);
  // The column's header is blank to the eye (B4) but named for a screen reader.
  const trailingHeadLabel = rowActionsHeader ?? tSafe("ui.dataTable.actions", "Actions");

  const columnsMenu = useMemo<DataTableColumnsMenu | undefined>(() => {
    if (!columnsKey) return undefined;
    const choices = columns.filter((col) => !col.hidden && col.hideable !== false);
    if (choices.length === 0) return undefined;
    const lastShowing = visibleColumns.length <= 1;
    return {
      columns: choices.map((col) => ({
        id: col.id,
        label: col.label ?? (typeof col.header === "string" ? col.header : col.id),
        visible: isShown(col),
        locked: lastShowing && isShown(col),
      })),
      onToggle: (columnId, visible) => {
        // The last column showing stays: a table of no columns is a blank box.
        if (!visible && visibleColumns.length <= 1) return;
        setColumnChoice((current) => {
          const next: ColumnChoice = {
            hidden: current.hidden.filter((id) => id !== columnId),
            shown: current.shown.filter((id) => id !== columnId),
          };
          (visible ? next.shown : next.hidden).push(columnId);
          writeColumnChoice(columnsKey, next);
          return next;
        });
      },
    };
  }, [columns, columnsKey, isShown, visibleColumns.length]);

  // Selection handlers
  const allSelected = useMemo(
    () => data.length > 0 && selectedItems.length === data.length,
    [data.length, selectedItems.length],
  );

  const someSelected = useMemo(
    () => selectedItems.length > 0 && selectedItems.length < data.length,
    [data.length, selectedItems.length],
  );

  const handleSelectAll = useCallback(() => {
    if (allSelected) {
      onSelectionChange?.([]);
    } else {
      onSelectionChange?.(data);
    }
  }, [allSelected, data, onSelectionChange]);

  const handleSelectRow = useCallback(
    (row: T) => {
      const key = row[keyField];
      const isSelected = selectedItems.some((item) => item[keyField] === key);
      if (isSelected) {
        onSelectionChange?.(
          selectedItems.filter((item) => item[keyField] !== key),
        );
      } else {
        onSelectionChange?.([...selectedItems, row]);
      }
    },
    [keyField, selectedItems, onSelectionChange],
  );

  const isRowSelected = useCallback(
    (row: T) => selectedItems.some((item) => item[keyField] === row[keyField]),
    [keyField, selectedItems],
  );

  // Render cell content
  const renderCell = useCallback((row: T, column: DataTableColumn<T>) => {
    if (column.cell) {
      return column.cell(row);
    }
    if (column.accessorKey) {
      const value = row[column.accessorKey];
      return value != null ? String(value) : "";
    }
    return null;
  }, []);

  // Loading skeleton
  if (isLoading && loadingMode === "replace") {
    return (
      <div className={cn("space-y-0", className)}>
        {(title || tabs || actions) && (
          <DataTableHeader
            title={title}
            description={description}
            titleIcon={titleIcon}
            actions={actions}
            isLoading
          />
        )}
        {(searchable || filters) && (
          <DataTableToolbar
            searchable={searchable}
            searchPlaceholder={searchPlaceholder}
            searchValue={searchValue}
            searchDebounceMs={searchDebounceMs}
            onSearchChange={onSearchChange}
            onSearchSubmit={onSearchSubmit}
            filters={filters}
            filterValues={filterValues}
            onFilterChange={onFilterChange}
            toolbarActions={toolbarActions}
            toolbarLayout={toolbarLayout}
            toolbarDensity={resolvedToolbarDensity}
            tabsVariant={tabsVariant}
            filtersVariant={filtersVariant}
            appearance={appearance}
            stackedTopControls={stackedTopControls}
            showToolbarSortButton={showToolbarSortButton}
            isLoading
            labels={toolbarLabels}
          />
        )}
        <DataTableSkeleton
          columns={
            visibleColumns.length + (selectable ? 1 : 0) + (hasTrailing ? 1 : 0)
          }
          rows={loadingRows}
          dense={dense}
          phoneMarks={
            folds
              ? [...(selectable ? [PHONE_TICK] : []), ...phoneMarks, ...(hasTrailing ? [PHONE_MENU] : [])]
              : undefined
          }
        />
      </div>
    );
  }

  // Web glow-up (D-503, DESIGN §7 A1): the list frame. The page's header stands on the page (title with its
  // count, one line, the actions), and the tabs, toolbar and table share one card: no card inside a card.
  return (
    <div data-slot="data-table" className={cn("flex flex-col gap-0", className)}>
      {/* Header with title and actions */}
      {(title || actions || gridView) && (
        <DataTableHeader
          title={title}
          description={description}
          titleIcon={titleIcon}
          count={titleCount ?? (pagination && !isCursorPagination(pagination) ? pagination.total : undefined)}
          viewSwitch={
            gridView ? (
              <div role="group" aria-label={gridView.labels?.view ?? "View"} className="inline-flex h-9 items-center rounded-button bg-muted p-1">
                {(["list", "grid"] as const).map((option) => (
                  <Button
                    key={option}
                    type="button"
                    variant="quiet"
                    size="icon-sm"
                    aria-pressed={view === option}
                    aria-label={option === "list" ? (gridView.labels?.list ?? "List") : (gridView.labels?.grid ?? "Grid")}
                    title={option === "list" ? (gridView.labels?.list ?? "List") : (gridView.labels?.grid ?? "Grid")}
                    onClick={() => chooseView(option)}
                    className={cn("size-7", view === option && "bg-card text-foreground shadow-e1 hover:bg-card")}
                  >
                    {option === "list" ? <List /> : <LayoutGrid />}
                  </Button>
                ))}
              </div>
            ) : undefined
          }
          // Tabs are now in Toolbar. The bulk actions are not here: they float at the bottom (DataTableBulkBar below),
          // so the page's own actions stay put while rows are chosen.
          actions={actions}
        />
      )}

      {/* The one card: toolbar and table */}
      <div className="overflow-hidden rounded-card border border-border bg-card text-card-foreground shadow-card office:border-border-strong">
        {/* Toolbar with search, filters, and tabs */}
        {(searchable || filters || tabs) && (
          <div>
            <DataTableToolbar
              searchable={searchable}
              searchPlaceholder={searchPlaceholder}
              searchValue={searchValue}
              searchDebounceMs={searchDebounceMs}
              onSearchChange={onSearchChange}
              onSearchSubmit={onSearchSubmit}
              filters={filters}
              filterValues={filterValues}
              onFilterChange={onFilterChange}
              toolbarActions={toolbarActions}
              toolbarLayout={toolbarLayout}
              toolbarDensity={resolvedToolbarDensity}
              tabsVariant={tabsVariant}
              filtersVariant={filtersVariant}
              appearance={appearance}
              stackedTopControls={stackedTopControls}
              showToolbarSortButton={showToolbarSortButton}
              tabs={tabs}
              activeTab={activeTab}
              onTabChange={onTabChange}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              onSortChange={onSortChange}
              totalItems={pagination && !isCursorPagination(pagination) ? pagination.total : undefined}
              columnsMenu={columnsMenu}
              labels={toolbarLabels}
              foldsOnPhone={folds}
            />
          </div>
        )}

        {/* The grid of cards (gridView) in the table's place */}
        {gridView && view === "grid" ? (
          error ? (
            <div className="p-6" data-slot="data-table-empty">{error}</div>
          ) : data.length === 0 && !isLoading ? (
            <div className="p-6">
              <EmptyState
                kind={searchValue ? "filtered" : "empty"}
                icon={emptyIcon || <Package />}
                title={emptyText}
                description={emptyDescription}
                primary={emptyAction}
                size="sm"
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
              {data.map((row) => (
                <div key={String(row[keyField])} className="min-w-0">
                  {gridView.render(row)}
                </div>
              ))}
            </div>
          )
        ) : (
        <>
        {/* MR-7: below sm every column shows (phoneShowsColumn) and the table scrolls sideways; the frame marks the edge
            with more columns (a phone paints no scrollbar), and the cells' phone-only summaries of the hidden columns
            give way (`data-table-phone-columns`, globals.css). */}
        <TableScrollFrame labels={{ left: tt("pos.scrollLeft", "Scroll left"), right: tt("pos.scrollRight", "Scroll right") }}>
        <Table containerClassName="scrollbar-visible data-table-phone-columns" {...parts.table}>
          <TableHeader {...parts.group}>
            <TableRow className={HEAD_ROW} {...parts.row}>
              {selectable && (
                <TableHead
                  {...parts.head}
                  {...(folds && PHONE_TICK)}
                  className={cn(
                    "w-[40px]",
                    HEAD_CELL,
                    appearance === "commerce" && "px-4",
                  )}
                >
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected}
                    onCheckedChange={handleSelectAll}
                    aria-label={selectAllLabel}
                  />
                </TableHead>
              )}
              {visibleColumns.map((column, colIndex) => (
                <TableHead
                  key={column.id}
                  {...parts.head}
                  // The folded head is one line: the select-all box and the columns to sort by; the rest is read, not seen.
                  data-phone={folds && column.sortable && onSortChange ? "sort" : undefined}
                  className={cn(
                    HEAD_CELL,
                    columnDividers && colIndex < visibleColumns.length - 1 && DIVIDER,
                    phoneShowsColumn(cn(column.className, column.headerClassName)),
                    column.sortable && "cursor-pointer select-none",
                    column.sortable && "hover:text-foreground",
                    column.sticky && STICKY_HEAD,
                    dense && "h-10 py-1.5",
                  )}
                  onClick={
                    column.sortable && onSortChange
                      ? () =>
                          onSortChange(
                            column.id,
                            sortColumn === column.id && sortDirection === "asc"
                              ? "desc"
                              : "asc",
                          )
                      : undefined
                  }
                >
                  {/* Inline, not block: a flex container ignores the
                      `text-end` a numeric column puts on its header cell, so
                      the label sat over empty space while its figures hugged
                      the right edge. An inline-level box obeys text-align. */}
                  <div className="inline-flex items-center gap-1 office:gap-1.5 office:align-middle">
                    <ColumnIcon id={column.id} role={column.role} />
                    {column.header}
                    {column.sortable && sortColumn === column.id && (
                      sortDirection === "asc" ? (
                        <ArrowUp aria-hidden className="size-3.5 text-ink-2" />
                      ) : (
                        <ArrowDown aria-hidden className="size-3.5 text-ink-2" />
                      )
                    )}
                  </div>
                </TableHead>
              ))}
              {hasTrailing && (
                <TableHead
                  {...parts.head}
                  className={cn(
                    // B4: 56 wide and blank (named for a screen reader); wider only where a row has a next step.
                    hasNextAction ? "w-px" : "w-14",
                    "pe-4 text-end",
                    HEAD_CELL,
                  )}
                >
                  <span className="sr-only">{trailingHeadLabel}</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody {...parts.group}>
            {isLoading && loadingMode === "rows" ? (
              Array.from({ length: loadingRows }).map((_, rowIndex) => (
                <TableRow
                  key={`loading-row-${rowIndex}`}
                  {...parts.row}
                  className={cn(appearance === "commerce" && "border-border")}
                >
                  {selectable && (
                    <TableCell
                      {...parts.cell}
                      {...(folds && PHONE_TICK)}
                      className={cn(
                        dense && "h-10 py-1.5",
                        appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                      )}
                    >
                      <Skeleton className="h-4 w-4 rounded-sm" />
                    </TableCell>
                  )}
                  {visibleColumns.map((column, colIndex) => (
                    <TableCell
                      key={`loading-cell-${column.id}-${rowIndex}`}
                      {...parts.cell}
                      {...phoneMarks[colIndex]}
                      className={cn(
                        columnDividers && colIndex < visibleColumns.length - 1 && DIVIDER,
                        phoneShowsColumn(column.className),
                        dense && "h-10 py-1.5",
                        appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                      )}
                    >
                      <Skeleton
                        className={cn(
                          "h-4",
                          colIndex === 0
                            ? "w-32"
                            : colIndex === visibleColumns.length - 1
                              ? "w-20"
                              : "w-24",
                        )}
                      />
                    </TableCell>
                  ))}
                  {hasTrailing && (
                    <TableCell
                      {...parts.cell}
                      {...(folds && PHONE_MENU)}
                      className={cn(
                        "pe-4",
                        dense && "h-10 py-1.5",
                        appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                      )}
                    >
                      <div className="flex justify-end">
                        <Skeleton className="h-8 w-8 rounded-md" />
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))
            ) : data.length === 0 || error ? null : (
              data.map((row, rowIndex) => {
                const key = String(row[keyField]);
                const selected = isRowSelected(row);
                const href = rowHref?.(row);
                const rowActionList = rowActionLists?.[rowIndex] ?? [];
                const cells = (
                  <>
                    {selectable && (
                      <TableCell
                        {...parts.cell}
                        {...(folds && PHONE_TICK)}
                        className={cn(
                          dense && "h-10 py-1.5",
                          appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                        )}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Checkbox
                          checked={selected}
                          onCheckedChange={() => handleSelectRow(row)}
                          aria-label={getSelectRowLabel(key)}
                        />
                      </TableCell>
                    )}
                    {visibleColumns.map((column, colIndex) => (
                      <TableCell
                        key={column.id}
                        {...parts.cell}
                        {...phoneMarks[colIndex]}
                        className={cn(
                          columnDividers && colIndex < visibleColumns.length - 1 && DIVIDER,
                          phoneShowsColumn(column.className),
                          column.sticky && stickyCell(Boolean(onRowClick || href)),
                          dense && "h-10 py-1.5",
                          appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                        )}
                      >
                        {column.truncate ? <TruncatedCell>{renderCell(row, column)}</TruncatedCell> : renderCell(row, column)}
                      </TableCell>
                    ))}
                    {hasTrailing && (
                      <TableCell
                        {...parts.cell}
                        {...(folds && PHONE_MENU)}
                        className={cn(
                          "pe-4",
                          dense && "h-10 py-1.5",
                          appearance === "commerce" && "px-(--cell-x) py-(--cell-y-commerce)",
                        )}
                      >
                        {/* A click on the blank part or the chevron is the row's own (isRowOwnClick leaves the menu and its items alone). */}
                        <div className="flex items-center justify-end gap-1">
                          {rowActions ? (
                            <DataTableRowActions
                              actions={rowActionList}
                              variant={rowActionsVariant}
                              nextInMenuOnPhone={folds}
                            />
                          ) : null}
                          {rowChevron && (onRowClick || href) ? (
                            <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-ink-3 rtl:rotate-180", folds && "max-sm:hidden")} />
                          ) : null}
                        </div>
                      </TableCell>
                    )}
                  </>
                );
                // TABLES (owner, 26 Nov): the whole row opens the record; its checkbox, menu, buttons and links keep
                // their own clicks (lib/row-click.ts).
                if (href) {
                  return (
                    <LinkedRow key={key} href={href} {...parts.row} data-state={selected ? "selected" : undefined}>
                      {cells}
                    </LinkedRow>
                  );
                }
                return (
                  <TableRow
                    key={key}
                    {...parts.row}
                    className={cn(onRowClick && CLICKABLE_ROW)}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={
                      onRowClick
                        ? (event: MouseEvent<HTMLTableRowElement>) => {
                            if (isRowOwnClick(event)) onRowClick(row);
                          }
                        : undefined
                    }
                    onKeyDown={
                      onRowClick
                        ? (event: KeyboardEvent<HTMLTableRowElement>) => {
                            if (!isRowEnter(event)) return;
                            event.preventDefault();
                            onRowClick(row);
                          }
                        : undefined
                    }
                    data-state={selected ? "selected" : undefined}
                  >
                    {cells}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        </TableScrollFrame>
        {/* B4: nothing to show, or a failed request, stands below the header row and outside the scroll frame. */}
        {!(isLoading && loadingMode === "rows") && (error || data.length === 0) ? (
          <div className="border-t border-border px-4 py-8" data-slot="data-table-empty">
            {error ?? (
              // DESIGN §4.9: nothing yet, or nothing found once the search or a filter narrowed the list.
              <EmptyState
                kind={searchValue || Object.values(filterValues ?? {}).some((value) => value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0)) ? "filtered" : "empty"}
                icon={emptyIcon || <Package />}
                title={emptyText}
                description={emptyDescription}
                primary={emptyAction}
                size="sm"
              />
            )}
          </div>
        ) : null}
        </>
        )}
      </div>
      {/* Pagination */}
      {pagination && (
        <DataTablePagination
          pagination={pagination}
          onPageChange={onPageChange}
          onCursorPageChange={onCursorPageChange}
          onPageSizeChange={onPageSizeChange}
          labels={paginationLabels}
          rowCount={data.length}
        />
      )}
      {/* TABLES (owner, 26 Nov; ref table-20): the chosen rows' actions float at the bottom centre. */}
      {bulkActions && bulkActions.length > 0 && (
        <DataTableBulkBar
          count={selectedItems.length}
          label={selectedLabel}
          actions={bulkActions.map((action) => ({
            id: action.id,
            label: action.label,
            icon: action.icon,
            variant: action.variant,
            disabled: action.disabled,
            onClick: () => action.onClick(selectedItems),
          }))}
          onClear={() => onSelectionChange?.([])}
          clearLabel={clearSelectionLabel}
        />
      )}
    </div>
  );
}

/**
 * A cell kept to one line (`column.truncate`): cut with an ellipsis, its full text as the hover title once it is
 * cut. The title is set on hover, so a cell holding elements (a name over a subtitle) reads right too.
 */
function TruncatedCell({ children }: { children: ReactNode }) {
  return (
    <span
      className="block max-w-64 truncate"
      onMouseEnter={(event) => {
        const box = event.currentTarget;
        box.title = box.scrollWidth > box.clientWidth ? (box.textContent ?? "") : "";
      }}
    >
      {children}
    </span>
  );
}

function DataTableSkeleton({
  columns,
  rows,
  dense,
  phoneMarks,
}: {
  columns: number;
  rows: number;
  dense?: boolean;
  /** A folded table's marks, one for each column, so its skeleton is as tall as its rows. */
  phoneMarks?: object[];
}) {
  return (
    <div className="overflow-hidden rounded-card border border-border bg-card shadow-card">
      <Table {...(phoneMarks && FOLD_PARTS.table)}>
        <TableHeader>
          <TableRow className={HEAD_ROW}>
            {Array.from({ length: columns }).map((_, i) => (
              <TableHead key={i} className={cn(dense && "h-10 py-1.5")}>
                <Skeleton className="h-4 w-20" />
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }).map((_, rowIndex) => (
            <TableRow key={rowIndex}>
              {Array.from({ length: columns }).map((_, colIndex) => (
                <TableCell key={colIndex} {...phoneMarks?.[colIndex]} className={cn(dense && "h-10 py-1.5")}>
                  <Skeleton
                    className={cn(
                      "h-4",
                      colIndex === 0 ? "w-8" : colIndex === 1 ? "w-32" : "w-16",
                    )}
                  />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
