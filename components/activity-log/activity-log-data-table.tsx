"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { History } from "@/components/icons/i/history";
import Link from "@/components/language/link";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
} from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { startOfDay, type DateRangePreset } from "@/components/ui/date-range-picker";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { ActivityActionBadge, FailedMarker } from "@/components/activity-log/activity-action";
import { ActivityLogDetailSheet } from "@/components/activity-log/activity-log-detail-sheet";
import { ActivityTime } from "@/components/activity-log/activity-time";
import { useActivityLabels } from "@/components/activity-log/activity-labels";
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from "@/config/audit.config";
import {
  ALL_TIME,
  LAST_30_DAYS,
  dateParamToFilterValue,
  filterValueToDateParam,
} from "@/lib/activity-log/date-param";
import type { ActivityLogPerson, ActivityLogRow } from "@/lib/activity-log/list";
import { ACTIVITY_LOG_PAGE_SIZE } from "@/lib/activity-log/page-size";
import { resourceHref } from "@/lib/activity-log/resource-links";
import { dayToLocalDate } from "@/lib/dates/date-filter";

/**
 * The Activity Log list.
 *
 * The query string is the whole state (see `useListNavigation`). The filters are
 * written through `navigate` below, not through the hook's `handleFilterChange`,
 * for two reasons that are this screen's own: a bare list is the last 30 days
 * and `date=all` is a real value that must stay in the URL (the hook drops
 * "all"), and several filters can be cleared in one click (the Filters menu's
 * "Clear all filters" calls once per filter, and each call there would start from
 * a query string that has not caught up with the one before).
 */

interface ActivityLogDataTableProps {
  data: ActivityLogRow[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  /** Everyone the person filter offers. */
  people?: ActivityLogPerson[];
  /** The server's clock when it read the page. */
  now: string;
  /**
   * The business day `now` falls on: "today" in the date picker. The server
   * reads every picked day in the business's timezone, so the calendar counts
   * the shop's days, not the viewer's.
   */
  today?: string;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
}

const FILTER_PARAMS = ["actor", "action", "resource", "outcome", "search"];
/** A window other than the default or "all time" narrows the list, so it counts as a filter. */
const narrowsList = (dateValue: string) => dateValue !== LAST_30_DAYS && dateValue !== ALL_TIME;

export function ActivityLogDataTable({
  data,
  pagination,
  people = [],
  now,
  today: businessToday,
  timeZone,
}: ActivityLogDataTableProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const labels = useActivityLabels();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const list = useListNavigation<ActivityLogRow>({
    items: data,
    pagination,
    filterIds: [],
    defaultPageSize: ACTIVITY_LOG_PAGE_SIZE,
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const openEntry = useCallback((row: ActivityLogRow) => {
    setSelectedId(row._id);
    setSheetOpen(true);
  }, []);

  // The query string as the last change left it. A second change in the same
  // event builds on this, not on `searchParams`, which lags a render behind.
  const pending = useRef<{ from: string; params: URLSearchParams } | null>(null);
  const [isFiltering, startFiltering] = useTransition();
  const navigate = useCallback(
    (updates: Record<string, string | undefined>) => {
      const from = searchParams.toString();
      if (pending.current?.from !== from) {
        pending.current = { from, params: new URLSearchParams(from) };
      }
      const params = pending.current.params;
      for (const [key, value] of Object.entries(updates)) {
        if (value) params.set(key, value);
        else params.delete(key);
      }
      params.delete("page");
      const query = params.toString();
      startFiltering(() => {
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
      });
    },
    [pathname, router, searchParams],
  );

  const handleFilterChange = useCallback(
    (filterId: string, value: string) => {
      if (filterId === "date") {
        navigate({ date: filterValueToDateParam(value) });
        return;
      }
      navigate({ [filterId]: value === "all" ? undefined : value });
    },
    [navigate],
  );

  const dateValue = dateParamToFilterValue(searchParams.get("date"));
  const isFiltered =
    narrowsList(dateValue) || FILTER_PARAMS.some((param) => Boolean(searchParams.get(param)));

  const clearFilters = useCallback(() => {
    navigate(Object.fromEntries(["date", ...FILTER_PARAMS].map((param) => [param, undefined])));
  }, [navigate]);

  const failedLabel = tSafe("activityLog.failed", "Failed");

  const columns = useMemo<DataTableColumn<ActivityLogRow>[]>(() => {
    // A phone gets Time and Summary, with the failure marker; everything else is
    // in the detail sheet. The Outcome column takes the marker over from `lg`.
    const actorName = (row: ActivityLogRow) =>
      row.userName ||
      row.userEmail ||
      (row.userRole === "system"
        ? tSafe("activityLog.system", "System")
        : tSafe("activityLog.unknownActor", "Unknown"));

    return [
      {
        id: "time",
        header: tSafe("activityLog.columns.time", "Time"),
        className: "w-[120px]",
        cell: (row) => (
          <ActivityTime
            iso={row.createdAt}
            timeZone={timeZone}
            openLabel={tSafe("activityLog.viewDetails", "View details")}
            onOpen={() => openEntry(row)}
          />
        ),
      },
      {
        id: "actor",
        header: tSafe("activityLog.columns.actor", "Actor"),
        className: "hidden w-[220px] lg:table-cell",
        cell: (row) => {
          const name = actorName(row);
          return (
            <div className="min-w-0 max-w-[220px]">
              <p className="truncate font-medium" title={row.userEmail || name}>
                {name}
              </p>
              {row.userRole ? (
                <Badge variant="outline" className="px-1.5 py-0 text-[11px] font-normal">
                  {labels.role(row.userRole)}
                </Badge>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "action",
        header: tSafe("activityLog.columns.action", "Action"),
        className: "hidden w-[170px] sm:table-cell",
        cell: (row) => <ActivityActionBadge action={row.action} resource={row.resource} />,
      },
      {
        id: "resource",
        header: tSafe("activityLog.columns.resource", "Record"),
        className: "hidden w-[200px] lg:table-cell",
        cell: (row) => {
          const href = resourceHref(row);
          const name = row.resourceName || row.resourceId || "—";
          return (
            <div className="min-w-0 max-w-[200px]">
              <p className="text-xs text-muted-foreground">{labels.resource(row.resource)}</p>
              {href ? (
                <Link
                  href={href}
                  // The row opens the entry; the link opens the record.
                  onClick={(event) => event.stopPropagation()}
                  className="block truncate font-medium text-action-ink hover:underline"
                  title={name}
                >
                  {name}
                </Link>
              ) : (
                <p className="truncate font-medium" title={name}>
                  {name}
                </p>
              )}
            </div>
          );
        },
      },
      {
        id: "summary",
        header: tSafe("activityLog.columns.summary", "What happened"),
        className: "min-w-[180px] max-w-[460px] whitespace-normal",
        cell: (row) => {
          const summary = labels.summary(row);
          return (
            <div className="min-w-0 space-y-1">
              <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{summary.text}</p>
              {summary.recorded ? (
                // The English sentence as recorded: it may hold an amount or a reason.
                <p lang="en" className="line-clamp-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {summary.recorded}
                </p>
              ) : null}
              {!row.success ? (
                <span className="lg:hidden">
                  <FailedMarker label={failedLabel} />
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "ip",
        header: tSafe("activityLog.columns.ip", "IP address"),
        className: "hidden w-[140px] 2xl:table-cell",
        cell: (row) => (
          <span className="font-mono text-xs text-muted-foreground">{row.ip || "—"}</span>
        ),
      },
      {
        id: "outcome",
        header: tSafe("activityLog.columns.outcome", "Outcome"),
        className: "hidden w-[110px] lg:table-cell",
        cell: (row) => (row.success ? null : <FailedMarker label={failedLabel} />),
      },
    ];
  }, [failedLabel, labels, openEntry, tSafe, timeZone]);

  const filters = useMemo<DataTableFilter[]>(() => {
    const allOption = { label: tSafe("activityLog.all", "All"), value: "all" };
    const byLabel = (a: { label: string }, b: { label: string }) =>
      a.label.localeCompare(b.label, locale);

    // The picker's period names, order and footer are the dashboard's, its
    // "Last 30 days" (`last30`) being this screen's default window; "all time"
    // is this screen's own, because a bare list is not "all time" here.
    // The shop's today. `periodPickerConfig` counts UTC days, so it is handed
    // that day's noon in UTC; the calendar paints days at the viewer's midnight.
    const clock = businessToday ? new Date(`${businessToday}T12:00:00.000Z`) : new Date(now);
    const today = businessToday ? dayToLocalDate(businessToday) : startOfDay(clock);
    const picker = periodPickerConfig(tSafe, locale, clock);
    const presets: DateRangePreset[] = [
      ...picker.presets.filter((preset) => preset.id !== "all"),
      {
        id: ALL_TIME,
        label: tSafe("activityLog.dates.allTime", "All time"),
        range: { from: today, to: today },
      },
    ];

    return [
      {
        id: "date",
        label: tSafe("activityLog.filters.date", "Date"),
        type: "date",
        // Beside the Filter button, naming the window the log is showing.
        inline: true,
        defaultValue: LAST_30_DAYS,
        date: { locale, ...picker, presets, maxDate: today },
      },
      {
        id: "actor",
        label: tSafe("activityLog.filters.person", "Person"),
        type: "select",
        options: [
          allOption,
          ...people.map((person) => ({ value: person.userId, label: person.name })),
        ],
      },
      {
        id: "action",
        label: tSafe("activityLog.filters.action", "Action"),
        type: "select",
        options: [
          allOption,
          ...AUDIT_ACTIONS.map((action) => ({ label: labels.action(action), value: action })).sort(
            byLabel,
          ),
        ],
      },
      {
        id: "resource",
        label: tSafe("activityLog.filters.resource", "Record type"),
        type: "select",
        options: [
          allOption,
          ...AUDIT_RESOURCES.map((resource) => ({
            label: labels.resource(resource),
            value: resource,
          })).sort(byLabel),
        ],
      },
      {
        id: "outcome",
        label: tSafe("activityLog.filters.outcome", "Outcome"),
        type: "select",
        options: [
          allOption,
          { label: tSafe("activityLog.outcomes.success", "Succeeded"), value: "success" },
          { label: tSafe("activityLog.outcomes.failed", "Failed"), value: "failed" },
        ],
      },
    ];
  }, [businessToday, labels, locale, now, people, tSafe]);

  const filterValues = useMemo<Record<string, string>>(
    () => ({
      date: dateValue,
      ...Object.fromEntries(
        ["actor", "action", "resource", "outcome"].map((param) => [
          param,
          searchParams.get(param) ?? "all",
        ]),
      ),
    }),
    [dateValue, searchParams],
  );

  const tableHeader = useMemo(
    () => buildAdminCommerceTableHeader({ title: tSafe("activityLog.title", "Activity log") }),
    [tSafe],
  );

  return (
    <>
      <DataTable
        data={list.items}
        columns={columns}
        keyField="_id"
        isLoading={list.isLoading || isFiltering}
        loadingMode="rows"
        title={tableHeader.title}
        actions={tableHeader.actions}
        searchable
        searchPlaceholder={tSafe(
          "activityLog.searchPlaceholder",
          "Search what happened, a record or an email",
        )}
        searchValue={searchParams.get("search") ?? ""}
        onSearchChange={(value) => navigate({ search: value.trim() || undefined })}
        filters={filters}
        filterValues={filterValues}
        onFilterChange={handleFilterChange}
        toolbarActions={tableHeader.toolbarActions}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        className="overflow-hidden [&_thead_th]:text-xs [&_tbody_td]:text-xs"
        onRowClick={openEntry}
        emptyIcon={<History className="h-8 w-8 text-muted-foreground/50" />}
        emptyMessage={
          isFiltered
            ? tSafe("activityLog.empty.noMatchTitle", "Nothing matches these filters")
            : tSafe("activityLog.empty.noActivityTitle", "No activity yet")
        }
        emptyDescription={
          isFiltered
            ? tSafe("activityLog.empty.noMatchDescription", "Try a wider date range, or clear a filter.")
            : tSafe(
                "activityLog.empty.noActivityDescription",
                "Changes made in the app are recorded here as they happen.",
              )
        }
        emptyAction={
          isFiltered ? (
            <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
              {tSafe("activityLog.empty.clearFilters", "Clear filters")}
            </Button>
          ) : undefined
        }
      />

      <ActivityLogDetailSheet
        entryId={selectedId}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        timeZone={timeZone}
      />
    </>
  );
}
