"use client";

import Link from "@/components/language/link";
import { cn } from "@/lib/utils";
import { useChosenTabInView } from "@/hooks/use-chosen-tab-in-view";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import {
  useState,
  useRef,
  useEffect,
  useCallback,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterChip } from "@/components/common/filter-chip";
import {
  DateRangePicker,
  formatAppliedDateRange,
  startOfDay,
  type AppliedDateRange,
} from "@/components/ui/date-range-picker";
import {
  dayToLocalDate,
  encodeDayRange,
  parseDayRange,
} from "@/lib/dates/date-filter";
import { encodeNumberRange, parseNumberRange } from "@/lib/filters/number-range";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Search } from "@/components/icons/i/search";
import { ArrowUpDown } from "@/components/icons/i/arrow-up-down";
import { LayoutList } from "@/components/icons/i/layout-list";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { X } from "@/components/icons/i/x";
import type {
  DataTableAction,
  DataTableColumnsMenu,
  DataTableDateFilter,
  DataTableFilter,
  DataTableRangeFilter,
  DataTableTab,
  DataTableToolbarLabels,
} from "./types";

type DateFilter = DataTableFilter & { date: DataTableDateFilter };

function isDateFilter(filter: DataTableFilter): filter is DateFilter {
  return filter.type === "date" && Boolean(filter.date);
}

/** A date filter with its own button in the toolbar rather than a row in the Filters menu. */
function isInlineDateFilter(filter: DataTableFilter): filter is DateFilter {
  return isDateFilter(filter) && Boolean(filter.inline);
}

type RangeFilter = DataTableFilter & { range: DataTableRangeFilter };

function isRangeFilter(filter: DataTableFilter): filter is RangeFilter {
  return filter.type === "range" && Boolean(filter.range);
}

/** A range filter's value as its menu row shows it: "100 – 500", "≥ 100" or "≤ 500". */
function formatRange(value: string): string | undefined {
  const range = parseNumberRange(value);
  if (!range) return undefined;
  if (range.min !== undefined && range.max !== undefined) {
    return `${range.min} – ${range.max}`;
  }
  return range.min !== undefined ? `≥ ${range.min}` : `≤ ${range.max}`;
}

/** What the range picker anchors to: anything that can measure itself. */
type Measurable = { getBoundingClientRect(): DOMRect };

/**
 * A range filter's two boxes and its Apply button. They mount when the picker
 * opens, so the boxes start from the value in the URL each time.
 */
function RangeFilterFields({
  range,
  value,
  onApply,
}: {
  range: DataTableRangeFilter;
  value: string;
  onApply: (value: string) => void;
}) {
  const current = parseNumberRange(value);
  const [min, setMin] = useState(
    current?.min !== undefined ? String(current.min) : "",
  );
  const [max, setMax] = useState(
    current?.max !== undefined ? String(current.max) : "",
  );
  const apply = () => onApply(encodeNumberRange(min, max));

  return (
    <div
      className="grid gap-2"
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        apply();
      }}
    >
      <label className="grid gap-1 text-caption text-ink-3">
        {range.minLabel}
        <Input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={min}
          onChange={(event) => setMin(event.target.value)}
          className="h-8 text-small text-foreground"
        />
      </label>
      <label className="grid gap-1 text-caption text-ink-3">
        {range.maxLabel}
        <Input
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={max}
          onChange={(event) => setMax(event.target.value)}
          className="h-8 text-small text-foreground"
        />
      </label>
      <Button type="button" size="sm" onClick={apply}>
        {range.applyLabel}
      </Button>
    </div>
  );
}

/**
 * A range filter's popover, under the Filter button like the date picker's.
 * It lives outside the Filters menu: a menu moves focus on typed characters
 * and closes its submenu on arrow keys, which is no place for a text box.
 */
function RangeFilterPicker({
  filter,
  value,
  open,
  onOpenChange,
  onChange,
  anchorRef,
}: {
  filter: RangeFilter;
  value: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: string) => void;
  anchorRef: RefObject<HTMLElement | null>;
}) {
  // After a click elsewhere focus belongs to what was clicked; otherwise it
  // goes back to the Filter button, as the date picker does.
  const dismissedOutsideRef = useRef(false);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchorRef as RefObject<Measurable>} />
      <PopoverContent
        align="end"
        sideOffset={10}
        className="w-56 p-3"
        onInteractOutside={() => {
          dismissedOutsideRef.current = true;
        }}
        onCloseAutoFocus={(event) => {
          const anchor = anchorRef.current;
          if (anchor && !dismissedOutsideRef.current) {
            event.preventDefault();
            anchor.focus();
          }
          dismissedOutsideRef.current = false;
        }}
      >
        <RangeFilterFields
          range={filter.range}
          value={value}
          onApply={(next) => {
            onChange(next);
            onOpenChange(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * What a date filter's value means to the picker and to the menu row.
 *
 * A picked range reads as its dates; a preset as its name, except "all", which
 * is no filter and so has nothing to show on the row — though it still marks
 * itself active in the picker, so "All time" is highlighted when nothing is set.
 */
function readDateFilter(
  date: DataTableDateFilter,
  value: string,
): { applied: AppliedDateRange; activePresetId?: string; label?: string } {
  const picked = parseDayRange(value);
  if (picked) {
    const applied = {
      from: dayToLocalDate(picked.from),
      to: dayToLocalDate(picked.to),
    };
    return {
      applied,
      label: formatAppliedDateRange(applied, date.locale),
    };
  }

  const preset = date.presets.find((candidate) => candidate.id === value);
  const today = startOfDay(new Date());
  return {
    applied: preset?.range ?? { from: today, to: today },
    activePresetId: preset?.id,
    label: preset && preset.id !== "all" ? preset.label : undefined,
  };
}

function DateFilterPicker({
  filter,
  value,
  open,
  onOpenChange,
  onChange,
  anchorRef,
  triggerClassName,
}: {
  filter: DateFilter;
  value: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: string) => void;
  /** Opens under this (the Filter button); none draws the picker's own button. */
  anchorRef?: RefObject<HTMLElement | null>;
  triggerClassName?: string;
}) {
  const { date } = filter;
  const { applied, activePresetId } = readDateFilter(date, value);

  return (
    <DateRangePicker
      open={open}
      onOpenChange={onOpenChange}
      anchorRef={anchorRef}
      // Its own button names a preset, "All time" included; a picked range reads as its dates.
      triggerLabel={anchorRef ? undefined : date.presets.find((preset) => preset.id === activePresetId)?.label}
      triggerClassName={triggerClassName}
      value={applied}
      locale={date.locale}
      align="end"
      collapseCalendar
      presets={date.presets}
      presetsTitle={date.presetsTitle}
      activePresetId={activePresetId}
      customLabel={date.customLabel}
      onSelectPreset={(preset) => onChange(preset.id)}
      onApply={(range) => onChange(encodeDayRange(range.from, range.to))}
      summary={date.summary}
      cancelLabel={date.cancelLabel}
      applyLabel={date.applyLabel}
      calendarProps={
        date.maxDate ? { disabled: { after: date.maxDate } } : undefined
      }
    />
  );
}

interface DataTableToolbarProps {
  searchable?: boolean;
  searchPlaceholder?: string;
  searchValue?: string;
  searchDebounceMs?: number;
  onSearchChange?: (value: string) => void;
  onSearchSubmit?: () => void;
  filters?: DataTableFilter[];
  filterValues?: Record<string, string>;
  onFilterChange?: (filterId: string, value: string) => void;
  tabs?: DataTableTab[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  totalItems?: number;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSortChange?: (column: string, direction: "asc" | "desc") => void;
  toolbarActions?: DataTableAction[];
  toolbarLayout?: "default" | "stacked";
  /** Focuses the search box when the toolbar appears. Off by default (no autofocus on load, DESIGN §6 U4: "/" focuses the box instead); a page that wants the box ready turns it on. */
  focusSearchOnMount?: boolean;
  toolbarDensity?: "default" | "compact";
  tabsVariant?: "pills" | "underline";
  filtersVariant?: "chips" | "dropdown";
  appearance?: "default" | "commerce";
  stackedTopControls?: ("focus-search" | "view-options" | "sort")[];
  showToolbarSortButton?: boolean;
  isLoading?: boolean;
  /** The table's Columns menu; without it the view-options button is not drawn. */
  columnsMenu?: DataTableColumnsMenu;
  labels?: DataTableToolbarLabels;
  /**
   * The table folds its rows on a phone (a column has `phone`): below sm the tabs stay on one line that scrolls sideways, the search
   * takes the full width and Filter and Export share the next line. A toolbar above a table that does not fold keeps its layout.
   */
  foldsOnPhone?: boolean;
  /** On the stacked toolbar's box, for one drawn on its own above a report rather than in a table. */
  className?: string;
}

function useDebouncedCallback(callback: (value: string) => void, delay: number) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestValueRef = useRef<string | null>(null);
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  const debounced = useCallback(
    (value: string) => {
      latestValueRef.current = value;
      if (timerRef.current) clearTimeout(timerRef.current);

      if (delay <= 0) {
        timerRef.current = null;
        callbackRef.current(value);
        return;
      }

      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        callbackRef.current(value);
      }, delay);
    },
    [delay],
  );

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const flush = useCallback(() => {
    if (!timerRef.current) return;

    clearTimeout(timerRef.current);
    timerRef.current = null;

    if (latestValueRef.current !== null) {
      callbackRef.current(latestValueRef.current);
    }
  }, []);

  return { debounced, cancel, flush };
}

function ToolbarActionButton({
  action,
  density,
  shareLine = false,
}: {
  action: DataTableAction;
  density: "default" | "compact";
  /** On a phone the button takes its share of the line (Filter and Export stand beside each other). */
  shareLine?: boolean;
}) {
  // Web glow-up (DESIGN §6 U4): the list's own actions (Export and the like) are Secondary pills at the end of the row.
  const size = density === "compact" ? "sm" : "default";
  const variant = action.variant ?? "secondary";
  const className = cn(action.className, shareLine && "max-sm:min-w-0 max-sm:flex-1");

  if (action.items?.length) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={variant}
            size={size}
            disabled={action.disabled}
            className={className}
          >
            {action.icon}
            <span>{action.label}</span>
            <ChevronDown aria-hidden className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          {action.items.map((item) => (
            <DropdownMenuItem
              key={item.id}
              onClick={item.onClick}
              disabled={item.disabled}
              asChild={Boolean(item.href)}
            >
              {item.href ? (
                <Link href={item.href}>
                  {item.icon}
                  <span>{item.label}</span>
                </Link>
              ) : (
                <>
                  {item.icon}
                  <span>{item.label}</span>
                </>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  if (action.href) {
    return (
      <Button
        variant={variant}
        size={size}
        asChild
        disabled={action.disabled}
        className={className}
      >
        <Link href={action.href}>
          {action.icon}
          <span>{action.label}</span>
        </Link>
      </Button>
    );
  }

  return (
    <Button
      variant={variant}
      size={size}
      onClick={action.onClick}
      disabled={action.disabled}
      className={className}
    >
      {action.icon}
      <span>{action.label}</span>
    </Button>
  );
}

/** The count on the Filter button: how many filters are set. */
function ToolbarFilterButton({
  activeFilterCount,
}: {
  activeFilterCount: number;
}) {
  return (
    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-action-soft px-1.5 text-micro font-semibold tabular-nums text-action-ink">
      {activeFilterCount}
    </span>
  );
}

/**
 * The list's views as the underline tab bar (DESIGN §4.5; the look of `UnderlineTabsTrigger`): ink words, the
 * accent underline under the chosen one, its count in a muted chip that turns accent-soft when chosen.
 * `trailing` is the row's end (the stacked layout's quiet icon controls).
 */
function ToolbarTabs({
  tabs,
  activeTab,
  onTabChange,
  trailing,
  foldsOnPhone,
}: {
  tabs: DataTableTab[];
  activeTab?: string;
  onTabChange?: (tabId: string) => void;
  trailing?: ReactNode;
  foldsOnPhone: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // On a phone the chosen tab is kept in sight when the row is scrolled (a row that fits does not move).
  useChosenTabInView(listRef);

  return (
    <div className={cn("flex items-start justify-between gap-3 border-b border-border px-4", foldsOnPhone && "max-sm:gap-0 max-sm:px-0")}>
      {/* MR-1 (the owner's choice): the tabs wrap onto more lines on a narrow screen, every one in sight; none sits
          off the screen behind a sideways scroll. A list that folds its rows on a phone (POS-107 1A) keeps them on one line instead:
          the row scrolls to the frame's edge, so a tab cut by it shows there is more. */}
      <div
        ref={listRef}
        className={cn("flex min-w-0 flex-1 flex-wrap gap-x-1", foldsOnPhone && "max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:scrollbar-hide")}
        data-testid="data-table-tabs"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              data-active={active}
              data-state={active ? "active" : "inactive"}
              onClick={() => onTabChange?.(tab.id)}
              className={cn(
                "group/toolbar-tab inline-flex flex-none items-center gap-2 border-b-2 px-3 py-2.5 text-body font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft",
                active
                  ? "border-action text-foreground"
                  : "border-transparent text-ink-2 hover:text-foreground",
              )}
            >
              {tab.label}
              {/* The counter of the underline tab bar: hidden while 0. */}
              {tab.count ? (
                <span
                  className={cn(
                    "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-micro tabular-nums",
                    active ? "bg-action-soft text-action-ink" : "bg-muted text-ink-2",
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {trailing ? <div className={cn("flex flex-none items-center gap-1 py-1", foldsOnPhone && "max-sm:pe-3")}>{trailing}</div> : null}
    </div>
  );
}

/**
 * A select filter as a chip: its name and a chevron, or once set its value with an × that clears it. The chip
 * opens the filter's options. The address parameter and the callback are the page's: this only draws.
 */
function SelectFilterChip({
  filter,
  currentValue,
  onChange,
  clearLabel,
}: {
  filter: DataTableFilter;
  currentValue: string | undefined;
  onChange: (value: string) => void;
  clearLabel: string;
}) {
  const set = Boolean(currentValue) && currentValue !== "all";
  const selected = filter.options?.find((option) => option.value === currentValue);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          label={filter.label}
          value={set ? (selected?.label ?? currentValue) : undefined}
          onClear={() => onChange("all")}
          clearLabel={clearLabel}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={12}
        className="max-h-[min(22rem,var(--radix-dropdown-menu-content-available-height))] min-w-44 overflow-y-auto overscroll-contain"
      >
        {filter.options?.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={currentValue === option.value}
            onCheckedChange={() =>
              onChange(currentValue === option.value ? "all" : option.value)
            }
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function DataTableToolbar({
  searchable = false,
  searchPlaceholder,
  searchValue = "",
  searchDebounceMs = 400,
  onSearchChange,
  onSearchSubmit,
  filters = [],
  filterValues = {},
  onFilterChange,
  tabs = [],
  activeTab,
  onTabChange,
  sortColumn,
  sortDirection = "desc",
  onSortChange,
  toolbarActions = [],
  toolbarLayout = "default",
  focusSearchOnMount = false,
  toolbarDensity = "default",
  // `tabsVariant`, `appearance`: kept so every caller still compiles; the pills / underline and default /
  // commerce looks are now the one look of DESIGN §4.5 and §6 U4.
  tabsVariant: _tabsVariant = "pills",
  filtersVariant = "chips",
  appearance: _appearance = "default",
  stackedTopControls = [],
  showToolbarSortButton = true,
  isLoading = false,
  columnsMenu,
  labels,
  foldsOnPhone = false,
  className,
}: DataTableToolbarProps) {
  const t = useTranslations();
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
  const text = {
    search: labels?.search ?? tt("ui.dataTable.search", "Search"),
    sort: labels?.sort ?? tt("ui.dataTable.sort", "Sort"),
    sortedAscending:
      labels?.sortedAscending ??
      tt("ui.dataTable.sortedAscending", "Sorted ascending"),
    sortedDescending:
      labels?.sortedDescending ??
      tt("ui.dataTable.sortedDescending", "Sorted descending"),
    viewOptions:
      labels?.viewOptions ?? tt("ui.dataTable.viewOptions", "View options"),
    columns: labels?.columns ?? tt("ui.dataTable.columns", "Columns"),
    focusSearch:
      labels?.focusSearch ?? tt("ui.dataTable.focusSearch", "Focus search"),
    filter: labels?.filter ?? tt("ui.dataTable.filter", "Filter"),
    clearAll: labels?.clearAll ?? tt("ui.dataTable.clearAll", "Clear all"),
    clearAllFilters:
      labels?.clearAllFilters ??
      tt("ui.dataTable.clearAllFilters", "Clear all filters"),
  };
  const [localSearch, setLocalSearch] = useState(() => ({
    propValue: searchValue,
    value: searchValue,
  }));
  const inputRef = useRef<HTMLInputElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  // A date or range filter's picker is a popover reached from a row in the Filters menu.
  // It opens once the menu has finished closing (see `onCloseAutoFocus`), so
  // the menu's focus handling and the picker's never run at the same time.
  const [openDateFilterId, setOpenDateFilterId] = useState<string | null>(null);
  const pendingDateFilterIdRef = useRef<string | null>(null);
  const isCompact = toolbarDensity === "compact";
  const stacked = toolbarLayout === "stacked";
  const localValue =
    localSearch.propValue === searchValue ? localSearch.value : searchValue;
  const setLocalValue = useCallback(
    (value: string) => {
      setLocalSearch({ propValue: searchValue, value });
    },
    [searchValue],
  );

  const {
    debounced: debouncedSearch,
    cancel: cancelDebouncedSearch,
    flush: flushDebouncedSearch,
  } = useDebouncedCallback(
    useCallback(
      (value: string) => {
        onSearchChange?.(value);
      },
      [onSearchChange],
    ),
    searchDebounceMs,
  );

  useEffect(() => {
    cancelDebouncedSearch();
  }, [cancelDebouncedSearch, searchValue]);

  // No autofocus on load (DESIGN §6 U4): a page that wants the search box ready asks for it.
  useEffect(() => {
    if (focusSearchOnMount && searchable) inputRef.current?.focus();
  }, [focusSearchOnMount, searchable]);

  // "/" focuses the search box, unless the key is going into a field, a menu or a dialog.
  useEffect(() => {
    if (!searchable) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
          target.closest?.('[role="dialog"], [role="menu"], [role="listbox"]'))
      ) {
        return;
      }
      const input = inputRef.current;
      // A toolbar on a hidden tab has no layout box: leave the key alone.
      if (!input || input.offsetParent === null) return;
      event.preventDefault();
      input.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchable]);

  const handleInputChange = (value: string) => {
    setLocalValue(value);
    debouncedSearch(value);
  };

  const handleClearSearch = () => {
    cancelDebouncedSearch();
    setLocalValue("");
    onSearchChange?.("");
  };

  const handleSearchSubmit = () => {
    flushDebouncedSearch();
    onSearchSubmit?.();
  };

  // The Filters menu's filters: an inline date filter shows its own value beside it.
  const menuFilters = filters.filter((filter) => !isInlineDateFilter(filter));
  const activeFilterCount = menuFilters.reduce((count, filter) => {
    const val = filterValues[filter.id];
    // A filter's default window is what the list shows with nothing chosen.
    return val && val !== "all" && val !== filter.defaultValue
      ? count + 1
      : count;
  }, 0);
  const hasActiveSearch = localValue.length > 0;
  const hasActiveFilters = activeFilterCount > 0;
  const canSort = Boolean(sortColumn && onSortChange);

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleSearchSubmit();
      return;
    }

    // Escape empties a search that has text, without closing a dialog the table sits in.
    if (event.key === "Escape" && hasActiveSearch) {
      event.stopPropagation();
      handleClearSearch();
    }
  };

  const handleSortClick = () => {
    if (!sortColumn || !onSortChange) return;
    onSortChange(sortColumn, sortDirection === "asc" ? "desc" : "asc");
  };

  const focusSearchInput = () => {
    inputRef.current?.focus();
  };

  const clearLabelFor = (filter: DataTableFilter) => `${filter.label}: ${text.clearAll}`;
  const clearFilter = (filterId: string) => onFilterChange?.(filterId, "all");

  if (isLoading) {
    return (
      <div
        data-slot="data-table-toolbar"
        className="flex items-center justify-between gap-3 border-b border-border px-4 py-3"
      >
        <Skeleton className="h-9 w-64 rounded-button" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-24 rounded-button" />
          <Skeleton className="h-9 w-24 rounded-button" />
        </div>
      </div>
    );
  }

  // The icon buttons at the end of the tab row (the stacked layout's `stackedTopControls`, and its Columns menu).
  const topControlClass = "text-ink-2 hover:text-foreground";
  const topControls =
    stacked && (stackedTopControls.length > 0 || columnsMenu) ? (
      <>
        {stackedTopControls.includes("focus-search") && searchable && (
          <Button
            type="button"
            variant="quiet"
            size="icon-sm"
            className={topControlClass}
            onClick={focusSearchInput}
            title={text.focusSearch}
            aria-label={text.focusSearch}
          >
            <Search aria-hidden className="size-4" />
          </Button>
        )}
        {columnsMenu && (
          <ColumnsMenuButton
            menu={columnsMenu}
            title={text.viewOptions}
            heading={text.columns}
            size="icon-sm"
            className={topControlClass}
          />
        )}
        {stackedTopControls.includes("sort") && canSort && (
          <Button
            type="button"
            variant="quiet"
            size="icon-sm"
            className={topControlClass}
            onClick={handleSortClick}
            title={
              sortDirection === "asc"
                ? text.sortedAscending
                : text.sortedDescending
            }
            aria-label={text.sort}
          >
            <ArrowUpDown aria-hidden className="size-4" />
          </Button>
        )}
      </>
    ) : null;

  // What the toolbar row holds. The stacked layout puts its Columns menu in the tab row (and, as before, only
  // when there are tabs); the default layout keeps it with the sort button at the row's end.
  const showSortInRow = canSort && (stacked ? showToolbarSortButton : true);
  const showColumnsInRow = Boolean(columnsMenu) && !stacked;
  const hasInlineDateFilter =
    filtersVariant === "dropdown" && filters.some(isInlineDateFilter);
  const hasFilterMenu = filtersVariant === "dropdown" && menuFilters.length > 0;
  const hasSelectChips =
    filtersVariant === "chips" &&
    filters.some((filter) => filter.type === "select" && filter.options);
  const rowHasContent =
    searchable ||
    hasFilterMenu ||
    hasInlineDateFilter ||
    hasSelectChips ||
    toolbarActions.length > 0 ||
    showSortInRow ||
    showColumnsInRow;

  if (tabs.length === 0 && !rowHasContent) return null;

  // Filter chips (DESIGN §4.5, §6 U4). The chips variant draws one chip per select filter, set or not. The
  // dropdown variant keeps its Filter menu for choosing, and adds a chip for each filter that is set, so what
  // is applied reads at a glance and clears with its ×.
  const filterChips = filters.map((filter) => {
    const currentValue = filterValues[filter.id];

    if (filtersVariant === "chips") {
      if (filter.type !== "select" || !filter.options) return null;
      return (
        <SelectFilterChip
          key={filter.id}
          filter={filter}
          currentValue={currentValue}
          onChange={(value) => onFilterChange?.(filter.id, value)}
          clearLabel={clearLabelFor(filter)}
        />
      );
    }

    if (isInlineDateFilter(filter)) return null;
    const isSet =
      Boolean(currentValue) &&
      currentValue !== "all" &&
      currentValue !== filter.defaultValue;
    if (!isSet || !currentValue) return null;

    if (isDateFilter(filter)) {
      const { label } = readDateFilter(filter.date, currentValue);
      if (!label) return null;
      return (
        <FilterChip
          key={filter.id}
          label={filter.label}
          value={label}
          onClick={() => setOpenDateFilterId(filter.id)}
          onClear={() => clearFilter(filter.id)}
          clearLabel={clearLabelFor(filter)}
        />
      );
    }
    if (isRangeFilter(filter)) {
      const summary = formatRange(currentValue);
      if (!summary) return null;
      return (
        <FilterChip
          key={filter.id}
          label={filter.label}
          value={summary}
          onClick={() => setOpenDateFilterId(filter.id)}
          onClear={() => clearFilter(filter.id)}
          clearLabel={clearLabelFor(filter)}
        />
      );
    }
    if (filter.type === "select" && filter.options) {
      return (
        <SelectFilterChip
          key={filter.id}
          filter={filter}
          currentValue={currentValue}
          onChange={(value) => onFilterChange?.(filter.id, value)}
          clearLabel={clearLabelFor(filter)}
        />
      );
    }
    return null;
  });

  // "Clear all": beside the chips when the chips variant has one set, or the dropdown variant has several.
  const showClearAll =
    filtersVariant === "chips"
      ? filters.some((filter) => {
          const value = filterValues[filter.id];
          return filter.type === "select" && Boolean(value) && value !== "all";
        })
      : activeFilterCount > 1;

  return (
    <div
      data-slot="data-table-toolbar"
      // The hairline under the toolbar; a page drawing it on its own can drop it with `border-b-0`.
      className={cn("border-b border-border", className)}
    >
      {tabs.length > 0 && (
        <ToolbarTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={onTabChange}
          trailing={topControls}
          foldsOnPhone={foldsOnPhone}
        />
      )}

      {rowHasContent && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 px-4",
            isCompact ? "py-2" : "py-3",
          )}
        >
          {searchable && (
            <div className={cn("relative min-w-[12rem] flex-1 sm:max-w-sm", foldsOnPhone && "max-sm:basis-full")}>
              <Search
                aria-hidden
                className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3"
              />
              <Input
                ref={inputRef}
                placeholder={searchPlaceholder ?? text.search}
                aria-label={searchPlaceholder ?? text.search}
                value={localValue}
                onChange={(e) => handleInputChange(e.target.value)}
                onKeyDown={handleInputKeyDown}
                className={cn(
                  "rounded-button ps-9 pe-9 shadow-none",
                  isCompact ? "h-8" : "h-9",
                )}
              />
              {hasActiveSearch ? (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label={text.clearAll}
                  title={text.clearAll}
                  className="absolute end-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-ink-3 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
                >
                  <X aria-hidden className="size-4" />
                </button>
              ) : (
                <kbd
                  aria-hidden
                  className="pointer-events-none absolute end-3 top-1/2 hidden -translate-y-1/2 rounded-sm border border-border bg-subtle px-1.5 text-caption text-ink-3 lg:inline-block"
                >
                  /
                </kbd>
              )}
            </div>
          )}

          {filterChips}

          {showClearAll && (
            <Button
              type="button"
              variant="quiet"
              size="sm"
              onClick={() => {
                (filtersVariant === "chips" ? filters : menuFilters).forEach(
                  (filter) => onFilterChange?.(filter.id, "all"),
                );
              }}
            >
              {text.clearAll}
            </Button>
          )}

          {filtersVariant === "dropdown" &&
            filters.filter(isInlineDateFilter).map((filter) => (
              <DateFilterPicker
                key={filter.id}
                filter={filter}
                value={filterValues[filter.id] || "all"}
                open={openDateFilterId === filter.id}
                onOpenChange={(open) =>
                  setOpenDateFilterId(open ? filter.id : null)
                }
                onChange={(value) => onFilterChange?.(filter.id, value)}
                // MR-4: its own width on a phone too (it was full width there), so it sits beside Export.
                triggerClassName={cn(
                  "w-auto rounded-button",
                  isCompact ? "h-8 px-3 text-small" : "h-9 px-4 text-body",
                )}
              />
            ))}

          {hasFilterMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={filterButtonRef}
                  variant="secondary"
                  size={isCompact ? "sm" : "default"}
                  className={cn(foldsOnPhone && "max-sm:min-w-0 max-sm:flex-1")}
                >
                  <SlidersHorizontal aria-hidden className="size-4" />
                  <span>{text.filter}</span>
                  {activeFilterCount > 0 && (
                    <ToolbarFilterButton activeFilterCount={activeFilterCount} />
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56"
                onCloseAutoFocus={(event) => {
                  const pendingId = pendingDateFilterIdRef.current;
                  if (!pendingId) return;
                  // The menu was closed to reach a picker: leave focus to
                  // the picker rather than handing it back to the button.
                  event.preventDefault();
                  pendingDateFilterIdRef.current = null;
                  setOpenDateFilterId(pendingId);
                }}
              >
                {menuFilters.map((filter) => {
                  if (isDateFilter(filter)) {
                    const { label } = readDateFilter(
                      filter.date,
                      filterValues[filter.id] || "all",
                    );
                    return (
                      <DropdownMenuItem
                        key={filter.id}
                        onSelect={() => {
                          pendingDateFilterIdRef.current = filter.id;
                        }}
                      >
                        <span>{filter.label}</span>
                        {label ? (
                          <span className="ms-auto max-w-[8.5rem] truncate text-caption text-ink-3">
                            {label}
                          </span>
                        ) : null}
                      </DropdownMenuItem>
                    );
                  }
                  if (isRangeFilter(filter)) {
                    const summary = formatRange(
                      filterValues[filter.id] || "all",
                    );
                    return (
                      <DropdownMenuItem
                        key={filter.id}
                        onSelect={() => {
                          pendingDateFilterIdRef.current = filter.id;
                        }}
                      >
                        <span>{filter.label}</span>
                        {summary ? (
                          <span className="ms-auto max-w-[8.5rem] truncate text-caption text-ink-3">
                            {summary}
                          </span>
                        ) : null}
                      </DropdownMenuItem>
                    );
                  }
                  if (filter.type !== "select" || !filter.options) return null;
                  const currentValue = filterValues[filter.id] || "all";
                  return (
                    <DropdownMenuSub key={filter.id}>
                      <DropdownMenuSubTrigger>
                        <span>{filter.label}</span>
                      </DropdownMenuSubTrigger>
                      {/* A filter with dozens of options (an audit log's actions and
                          record types) scrolls inside a short list instead of
                          stretching edge to edge: capped at 22rem, or the room the
                          menu has when that is less, with a gap to the screen edge. */}
                      <DropdownMenuSubContent
                        collisionPadding={12}
                        className="max-h-[min(22rem,var(--radix-dropdown-menu-content-available-height))] w-52 overflow-y-auto overscroll-contain"
                      >
                        {filter.options.map((option) => (
                          <DropdownMenuCheckboxItem
                            key={option.value}
                            checked={currentValue === option.value}
                            onCheckedChange={() =>
                              onFilterChange?.(
                                filter.id,
                                currentValue === option.value ? "all" : option.value,
                              )
                            }
                          >
                            {option.label}
                          </DropdownMenuCheckboxItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  );
                })}
                {hasActiveFilters && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        menuFilters.forEach((filter) =>
                          onFilterChange?.(filter.id, "all"),
                        );
                      }}
                    >
                      {text.clearAllFilters}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {filtersVariant === "dropdown" &&
            menuFilters.filter(isDateFilter).map((filter) => (
              <DateFilterPicker
                key={filter.id}
                filter={filter}
                value={filterValues[filter.id] || "all"}
                open={openDateFilterId === filter.id}
                onOpenChange={(open) =>
                  setOpenDateFilterId(open ? filter.id : null)
                }
                onChange={(value) => onFilterChange?.(filter.id, value)}
                anchorRef={filterButtonRef}
              />
            ))}

          {filtersVariant === "dropdown" &&
            filters.filter(isRangeFilter).map((filter) => (
              <RangeFilterPicker
                key={filter.id}
                filter={filter}
                value={filterValues[filter.id] || "all"}
                open={openDateFilterId === filter.id}
                onOpenChange={(open) =>
                  setOpenDateFilterId(open ? filter.id : null)
                }
                onChange={(value) => onFilterChange?.(filter.id, value)}
                anchorRef={filterButtonRef}
              />
            ))}

          {/* `ms-auto`: the actions, sort and columns sit at the row's end, whatever precedes them. */}
          {(toolbarActions.length > 0 || showSortInRow || showColumnsInRow) && (
            <div className={cn("ms-auto flex flex-wrap items-center justify-end gap-2", foldsOnPhone && "max-sm:min-w-0 max-sm:flex-1 max-sm:flex-nowrap")}>
              {toolbarActions.map((action) => (
                <ToolbarActionButton
                  key={action.id}
                  action={action}
                  density={toolbarDensity}
                  shareLine={foldsOnPhone}
                />
              ))}

              {showSortInRow && (
                <Button
                  type="button"
                  variant="secondary"
                  size={isCompact ? "icon-sm" : "icon"}
                  title={text.sort}
                  aria-label={text.sort}
                  onClick={handleSortClick}
                >
                  <ArrowUpDown aria-hidden className="size-4" />
                </Button>
              )}

              {showColumnsInRow && columnsMenu && (
                <ColumnsMenuButton
                  menu={columnsMenu}
                  title={text.viewOptions}
                  heading={text.columns}
                  size={isCompact ? "icon-sm" : "icon"}
                  className="text-ink-2 hover:text-foreground"
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The view-options button: which of the table's columns show. */
function ColumnsMenuButton({
  menu,
  title,
  heading,
  size,
  className,
}: {
  menu: DataTableColumnsMenu;
  title: string;
  heading: string;
  size: "icon" | "icon-sm";
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={size}
          className={className}
          title={title}
          aria-label={title}
        >
          <LayoutList className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{heading}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {menu.columns.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={column.visible}
            // The last column showing stays.
            disabled={column.locked}
            onCheckedChange={(checked) => menu.onToggle(column.id, checked === true)}
            // Stays open, so several columns can be switched at once.
            onSelect={(event) => event.preventDefault()}
          >
            {column.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
