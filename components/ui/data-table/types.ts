"use client";

import { ReactNode } from "react";
import type {
  AppliedDateRange,
  DateRangePreset,
} from "@/components/ui/date-range-picker";

export interface DataTableColumn<T> {
  id: string;
  header: string | ReactNode;
  accessorKey?: keyof T;
  cell?: (row: T) => ReactNode;
  className?: string;
  headerClassName?: string;
  sortable?: boolean;
  /** Left out altogether (a permission, a switched-off feature); never offered in the Columns menu. */
  hidden?: boolean;
  /** The column's name in the Columns menu, for a header that is not a string. */
  label?: string;
  /** False keeps it out of the Columns menu, always shown (the name column). */
  hideable?: boolean;
  /** Hidden until someone shows it from the Columns menu. */
  defaultHidden?: boolean;
  /**
   * Stays at the start edge while the table scrolls sideways (the column that names the row). Deliberately simple: it is `position:
   * sticky` with `start-0`, so it is only right for the FIRST visible column (one column, no selection column before it). The
   * `role` ordering below moves only money and status columns (to the end), so a first column without a role stays first.
   */
  sticky?: boolean;
  /**
   * Hidden while the rows on this page all leave it empty (a PO number that is "—" everywhere); it stays in the
   * Columns menu, and showing it there keeps it. `true` reads the cell's `accessorKey` value; a function says per
   * row whether the cell has nothing to show. A page with no rows keeps the column. It is decided per page, but a
   * column once drawn with something in it stays for as long as the table is on screen, so paging does not make
   * columns jump; a table with a `columnsKey` also lets someone pin it from the Columns menu.
   */
  hideWhenEmpty?: boolean | ((row: T) => boolean);
  /**
   * Where the column sits whatever its place in `columns`: money just before the status, the status last (B4), so
   * the figure and the state people scan for are never the columns that scroll away.
   */
  role?: "money" | "status";
  /** One line, cut with an ellipsis and its full text as the hover title (a name, an address, a note). */
  truncate?: boolean;
  /**
   * POS-107 N5: its place in the folded row. Below 640 a table that gives any column a place draws each row as two lines of 60
   * in all, with nothing to scroll sideways for: `title` with the status (`end`) across from it, and under them the facts
   * (`sub`, up to three, in the order of the columns) with the amount (`endSub`). A column without a place is left out there. The
   * same cells stand in both widths (globals.css lays them out again), so what a phone has no room for carries `max-sm:hidden`.
   */
  phone?: DataTablePhonePlace;
  /**
   * A `title` that asks for the whole first line: it runs on to the menu over the amount's column (no status or amount stands
   * across from it), may take two lines for a long name, and a cell's own second line (the code under a product's name) is
   * left out. Only a list that sets it changes; the rest keep the title's usual place.
   */
  phoneWide?: boolean;
}

/** Where a column stands in the folded row. Columns share a place only as `sub`, or when a row shows at most one of them there. */
export type DataTablePhonePlace = "title" | "sub" | "end" | "endSub";

/** The Columns menu: which columns a table that has one shows, and the switch for each. */
export interface DataTableColumnsMenu {
  /** `locked`: the last column showing, which cannot be hidden. */
  columns: { id: string; label: string; visible: boolean; locked: boolean }[];
  onToggle: (columnId: string, visible: boolean) => void;
}

export interface DataTableTab {
  id: string;
  label: string;
  count?: number;
  filter?: Record<string, unknown>;
}

export interface DataTableAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  href?: string;
  items?: DataTableAction[];
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
  disabled?: boolean;
  /** Short secondary line under the label, e.g. why the action is disabled. */
  hint?: string;
  /**
   * The row's next step ("Pay out", "Receive", "Open"): drawn beside the ⋯ as a small ghost text button that is
   * always there, and left out of the ⋯ menu. One per row; a second is ignored.
   */
  next?: boolean;
  className?: string;
}

export interface DataTableBulkAction<T> {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick: (selectedItems: T[]) => void | Promise<void>;
  variant?: "default" | "secondary" | "outline" | "ghost" | "destructive";
  disabled?: boolean;
}

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * posify-cloud (W0.3a, D-176): a native list's keyset page. The platform's own lists page by
 * cursor (R2.3, D-101: `?limit=&cursor=` answers `{ items, nextCursor }`), so there is no total
 * and no page to jump to: the table goes forward by the answer's cursor and back over the cursors
 * already seen (`useCursorPages` keeps them). Posify's lists keep their page numbers.
 */
export interface DataTableCursorPagination {
  mode: "cursor";
  /** The page's place in the walk, 0 for the first. */
  pageIndex: number;
  /** The `limit` each page asks for. */
  pageSize: number;
  /** The answer's `nextCursor`: null on the last page. */
  nextCursor: string | null;
}

/** Which way a cursor page moves. */
export type DataTableCursorMove = "next" | "previous";

export const isCursorPagination = (pagination: DataTablePagination | DataTableCursorPagination): pagination is DataTableCursorPagination =>
  "mode" in pagination && pagination.mode === "cursor";

export interface DataTablePaginationLabels {
  showing?: string;
  to?: string;
  of?: string;
  results?: string;
  rowsPerPage?: string;
  /** Cursor mode: the Previous and Next buttons' names, when a screen gives them. */
  previous?: string;
  next?: string;
}

export interface DataTableToolbarLabels {
  cancel?: string;
  search?: string;
  sort?: string;
  sortedAscending?: string;
  sortedDescending?: string;
  viewOptions?: string;
  /** The Columns menu's heading. */
  columns?: string;
  focusSearch?: string;
  filter?: string;
  clearAll?: string;
  clearAllFilters?: string;
}

/**
 * What a `type: "date"` filter needs to draw its picker.
 *
 * The filter's value is a preset's id, or two days joined by `_` for a picked
 * range (see `lib/date-filter.ts`); "all" is no filter, so a preset with that
 * id clears it. The table supplies the presets because what "this week" means
 * belongs to the screen, not to the generic toolbar.
 */
export interface DataTableDateFilter {
  locale: string;
  presets: DateRangePreset[];
  presetsTitle?: string;
  customLabel: string;
  cancelLabel: string;
  applyLabel: string;
  /** Footer text beside Apply, given the range currently drafted. */
  summary?: (draft: AppliedDateRange | null) => ReactNode;
  /** Days after this one cannot be picked. */
  maxDate?: Date;
}

/**
 * What a `type: "range"` filter needs to draw its two boxes.
 *
 * The filter's value is one string, `min_max` — either end may be empty
 * (`lib/filters/number-range.ts`); "all" is no filter. Drawn in the dropdown
 * variant's Filters menu only.
 */
export interface DataTableRangeFilter {
  minLabel: string;
  maxLabel: string;
  applyLabel: string;
}

export interface DataTableFilter {
  id: string;
  label: string;
  type: "select" | "search" | "date" | "range";
  options?: { label: string; value: string }[];
  placeholder?: string;
  /** Required for `type: "date"`. */
  date?: DataTableDateFilter;
  /** Required for `type: "range"`. */
  range?: DataTableRangeFilter;
  /**
   * A `type: "date"` filter drawn as its own button beside the Filter button,
   * naming the period in force, instead of a row in the dropdown variant's
   * Filters menu. It is not counted on the Filter button's badge.
   */
  inline?: boolean;
  /**
   * The value a bare list stands for when it is not "all", e.g. a date filter
   * whose default window is the last 30 days. It is shown on the row but not
   * counted as an active filter, and clearing a filter returns to it.
   */
  defaultValue?: string;
}

export interface DataTableProps<T> {
  data: T[];
  columns: DataTableColumn<T>[];
  keyField: keyof T;
  isLoading?: boolean;
  loadingMode?: "replace" | "rows";
  loadingRows?: number;

  // Header
  title?: string;
  /** The number shown beside the title when the table has no pager to count with (a list read whole, searched in the browser). */
  titleCount?: number;
  /** A line under the title: what the list is for. */
  description?: string;
  titleIcon?: ReactNode;
  tabs?: DataTableTab[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  actions?: DataTableAction[];

  // Selection
  selectable?: boolean;
  selectedItems?: T[];
  onSelectionChange?: (items: T[]) => void;
  bulkActions?: DataTableBulkAction<T>[];

  // Search & Filters
  searchable?: boolean;
  searchPlaceholder?: string;
  searchValue?: string;
  searchDebounceMs?: number;
  onSearchChange?: (value: string) => void;
  onSearchSubmit?: () => void;
  filters?: DataTableFilter[];
  filterValues?: Record<string, string>;
  onFilterChange?: (filterId: string, value: string) => void;
  toolbarActions?: DataTableAction[];
  toolbarLayout?: "default" | "stacked";
  toolbarDensity?: "default" | "compact";
  tabsVariant?: "pills" | "underline";
  filtersVariant?: "chips" | "dropdown";
  appearance?: "default" | "commerce";
  stackedTopControls?: ("focus-search" | "view-options" | "sort")[];
  showToolbarSortButton?: boolean;
  /**
   * Gives the table a Columns menu (the toolbar's view-options button) and
   * names where this browser keeps the choice. Without it there is no button.
   */
  columnsKey?: string;

  // Pagination: Posify's pages, or a native list's cursor pages (posify-cloud, D-176)
  pagination?: DataTablePagination | DataTableCursorPagination;
  onPageChange?: (page: number) => void;
  /** Cursor mode: Next (the page `nextCursor` names) or Previous. */
  onCursorPageChange?: (move: DataTableCursorMove) => void;
  onPageSizeChange?: (pageSize: number) => void;
  paginationLabels?: DataTablePaginationLabels;

  // Sorting
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSortChange?: (column: string, direction: "asc" | "desc") => void;

  // Row actions
  /**
   * The whole row is clickable (TABLES, owner 26 Nov): a click anywhere on it but a checkbox, menu, button, link or
   * field calls this, and so does Enter on the focused row. `rowHref` is the better choice where the row opens a page.
   */
  onRowClick?: (row: T) => void;
  /**
   * The page a row opens (its record), written as the app writes paths (`/products/12`): a click anywhere on the row
   * but its interactive parts goes there through the app's router, ctrl, cmd, shift or the middle button opens it in
   * a new tab, and Enter on the focused row opens it. Undefined for a row that opens nothing; then `onRowClick`, if
   * given, still answers. Where both answer for a row, `rowHref` wins.
   */
  rowHref?: (row: T) => string | undefined;
  /** Hairlines between the columns (not beside the checkbox or the actions column). Default false: rows only (B4). */
  columnDividers?: boolean;
  rowActions?: (row: T) => DataTableAction[];
  rowActionsHeader?: string | ReactNode;
  rowActionsVariant?: "dropdown" | "inline" | "inline-soft" | "split";

  // Labels
  toolbarLabels?: DataTableToolbarLabels;

  /** Draw the chevron at the end of a row that opens its record (and its column where the table has no row actions). Default true. */
  rowChevron?: boolean;
  /** A request that failed: drawn in the body's place (the grid view's too), below the header row and outside the scroll frame. */
  error?: ReactNode;

  // Empty state
  emptyMessage?: string;
  emptyIcon?: ReactNode;
  /** A line under the message: what to do about it. */
  emptyDescription?: string;
  /** Under the message, e.g. a "Clear filters" button. */
  emptyAction?: ReactNode;

  // Customization
  className?: string;
  dense?: boolean;

  /**
   * Web glow-up (Q12, Miro M5): an optional grid of cards beside the table, for things with a picture (products,
   * categories). The toolbar, tabs, selection header and pagination stay; only the body changes. The choice is
   * remembered per browser under `storageKey`. Absent, the list is a table only.
   */
  gridView?: {
    render: (row: T) => ReactNode;
    /** The look a first visit shows (default "list"). */
    defaultView?: "list" | "grid";
    storageKey?: string;
    /** The switch's words; default English. */
    labels?: { list: string; grid: string; view: string };
  };
}
