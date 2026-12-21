"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { ListTodo } from "@/components/icons/i/list-todo";
import { UserRound } from "@/components/icons/i/user-round";
import { PageHeader } from "@/components/common/page-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { formatAppliedDateRange, rangeLengthDays, type AppliedDateRange, type DateRangePreset } from "@/components/ui/date-range-picker";
import { DataTable, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import Link from "@/components/language/link";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerTaskCounts, CustomerTaskFilter, CustomerTaskView } from "@/lib/customers/customer-task-list";
import { addDays } from "@/lib/dates/business-time";
import { dayToLocalDate, parseDayRange } from "@/lib/dates/date-filter";
import { formatPartyPhone } from "@/lib/parties/contact";
import { TaskDue, TaskStatusBadge, useCloseTask, type TaskText } from "./task-ui";

const STATUSES: readonly CustomerTaskFilter[] = ["open", "overdue", "done", "cancelled", "all"];
const PAGE_SIZE = 25;
const NO_COUNTS: CustomerTaskCounts = { open: 0, overdue: 0, dueToday: 0, doneRecently: 0 };

type Who = "mine" | "everyone";
type DuePreset = "today" | "tomorrow" | "next7" | "last7" | "thisMonth" | "nextMonth";

/** The due-day presets, as business days from today: follow-ups look ahead as much as back. */
function duePresets(today: string): Record<DuePreset, { from: string; to: string }> {
  const [year, month] = today.split("-").map(Number);
  const firstOf = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}-01`;
  const nextMonth = month === 12 ? [year + 1, 1] : [year, month + 1];
  const afterNext = nextMonth[1] === 12 ? [nextMonth[0] + 1, 1] : [nextMonth[0], nextMonth[1] + 1];
  return {
    today: { from: today, to: today },
    tomorrow: { from: addDays(today, 1), to: addDays(today, 1) },
    next7: { from: today, to: addDays(today, 6) },
    last7: { from: addDays(today, -6), to: today },
    thisMonth: { from: firstOf(year, month), to: addDays(firstOf(nextMonth[0], nextMonth[1]), -1) },
    nextMonth: { from: firstOf(nextMonth[0], nextMonth[1]), to: addDays(firstOf(afterNext[0], afterNext[1]), -1) },
  };
}
/**
 * Customers → Follow-ups (docs/CRM_PLAN.md P48, X2-D): the calls and visits
 * to make, soonest first. "My tasks" for everyone who sees customers;
 * "Everyone's tasks" at the viewer's branches for whoever may give tasks to
 * others (`customers.edit`). Narrowed by status, the day due and the branch;
 * an open task is marked done or cancelled from its row. Tasks are made on
 * the customer's page.
 */
export function FollowUpsContent({
  canAssign,
  branches,
  initialToday,
}: {
  canAssign: boolean;
  /** The branches the viewer works at, for the branch filter. */
  branches: Array<{ id: string; name: string }>;
  /** The business's today, until the list answers with its own. */
  initialToday: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations()) as TaskText;
  const locale = useLocale();
  const [who, setWho] = useState<Who>("mine");
  const [status, setStatus] = useState<CustomerTaskFilter>("open");
  const [filterValues, setFilterValues] = useState<Record<string, string>>({ due: "all", branch: "all" });
  const [page, setPage] = useState(1);
  const [today, setToday] = useState(initialToday);
  const [data, setData] = useState<{ items: CustomerTaskView[]; total: number; counts: CustomerTaskCounts }>({ items: [], total: 0, counts: NO_COUNTS });
  const [isLoading, setIsLoading] = useState(true);
  const loadId = useRef(0);

  const presets = useMemo(() => duePresets(today), [today]);
  const dueRange = useMemo(() => {
    const value = filterValues.due;
    if (!value || value === "all") return null;
    return presets[value as DuePreset] ?? parseDayRange(value);
  }, [filterValues.due, presets]);

  const load = useCallback(async () => {
    const id = ++loadId.current;
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ who, status, page: String(page), limit: String(PAGE_SIZE) });
      if (dueRange) {
        params.set("from", dueRange.from);
        params.set("to", dueRange.to);
      }
      if (filterValues.branch && filterValues.branch !== "all") params.set("locationId", filterValues.branch);
      const result = await apiClient.get<{ items: CustomerTaskView[]; total: number; counts: CustomerTaskCounts; today: string }>(
        `/api/customer-tasks?${params.toString()}`,
      );
      if (id !== loadId.current) return;
      setData({ items: result.items, total: result.total, counts: result.counts });
      setToday(result.today);
    } catch (error) {
      if (id === loadId.current) toast.error(describeApiError(error, tSafe("customers.tasks.loadFailed", "Follow-ups could not be loaded")));
    } finally {
      if (id === loadId.current) setIsLoading(false);
    }
  }, [dueRange, filterValues.branch, page, status, tSafe, who]);

  useEffect(() => {
    void load();
  }, [load]);

  const closeTask = useCloseTask(tSafe, load);

  const statusLabel = useCallback(
    (value: CustomerTaskFilter) =>
      ({
        open: tSafe("customers.tasks.tabs.open", "Open"),
        overdue: tSafe("customers.tasks.tabs.overdue", "Late"),
        done: tSafe("customers.tasks.tabs.done", "Done"),
        cancelled: tSafe("customers.tasks.tabs.cancelled", "Cancelled"),
        all: tSafe("customers.tasks.tabs.all", "All"),
      })[value],
    [tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () =>
      STATUSES.map((value) => ({
        id: value,
        label: statusLabel(value),
        ...(value === "open" ? { count: data.counts.open } : value === "overdue" ? { count: data.counts.overdue } : {}),
      })),
    [data.counts.open, data.counts.overdue, statusLabel],
  );

  const filters = useMemo<DataTableFilter[]>(() => {
    const presetLabels: Record<DuePreset, string> = {
      today: tSafe("customers.tasks.dueFilter.today", "Today"),
      tomorrow: tSafe("customers.tasks.dueFilter.tomorrow", "Tomorrow"),
      next7: tSafe("customers.tasks.dueFilter.next7", "Next 7 days"),
      last7: tSafe("customers.tasks.dueFilter.last7", "Last 7 days"),
      thisMonth: tSafe("customers.tasks.dueFilter.thisMonth", "This month"),
      nextMonth: tSafe("customers.tasks.dueFilter.nextMonth", "Next month"),
    };
    const datePresets: DateRangePreset[] = (Object.keys(presetLabels) as DuePreset[]).map((key) => ({
      id: key,
      label: presetLabels[key],
      range: { from: dayToLocalDate(presets[key].from), to: dayToLocalDate(presets[key].to) },
    }));
    const list: DataTableFilter[] = [
      {
        id: "due",
        label: tSafe("customers.tasks.dueFilter.label", "Due"),
        type: "date",
        inline: true,
        date: {
          locale,
          presets: datePresets,
          presetsTitle: tSafe("customers.tasks.dueFilter.title", "Due"),
          customLabel: tSafe("customers.tasks.dueFilter.custom", "Custom range"),
          cancelLabel: tSafe("common.cancel", "Cancel"),
          applyLabel: tSafe("common.apply", "Apply"),
          summary: (draft: AppliedDateRange | null) =>
            draft
              ? `${formatAppliedDateRange(draft, locale)} · ${tSafe("customers.tasks.dueFilter.days", "{count, plural, one {# day} other {# days}}", { count: rangeLengthDays(draft) })}`
              : tSafe("customers.tasks.dueFilter.pickTwo", "Pick a start and an end"),
        },
      },
    ];
    if (branches.length > 1) {
      list.push({
        id: "branch",
        label: tSafe("customers.tasks.columns.branch", "Branch"),
        type: "select",
        options: branches.map((branch) => ({ label: branch.name, value: branch.id })),
      });
    }
    return list;
  }, [branches, locale, presets, tSafe]);

  const columns = useMemo<DataTableColumn<CustomerTaskView>[]>(
    () => [
      {
        id: "task",
        header: tSafe("customers.tasks.columns.task", "Follow-up"),
        cell: (row) => (
          <div className="flex min-w-0 max-w-[28rem] flex-col gap-0.5">
            <span className="text-sm font-medium">{row.title}</span>
            {row.note ? <span className="text-muted-foreground line-clamp-2 text-xs">{row.note}</span> : null}
            {row.source !== "manual" ? (
              <span className="text-muted-foreground text-xs">
                {row.source === "due"
                  ? tSafe("customers.tasks.source.due", "From the due reminders")
                  : row.source === "feedback"
                    ? tSafe("customers.tasks.source.feedback", "From a low rating")
                    : tSafe("customers.tasks.source.other", "Made by posify")}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: "customer",
        header: tSafe("customers.tasks.columns.customer", "Customer"),
        cell: (row) => (
          <div className="flex min-w-0 flex-col gap-0.5">
            <Link href={`/customers/${row.customerId}`} className="text-sm font-medium hover:underline">
              {row.customerName}
            </Link>
            {row.customerPhone ? <span className="text-muted-foreground text-xs tabular-nums">{formatPartyPhone(row.customerPhone)}</span> : null}
          </div>
        ),
      },
      {
        id: "due",
        header: tSafe("customers.tasks.columns.due", "Due"),
        className: "w-[140px]",
        cell: (row) => <TaskDue task={row} today={today} locale={locale} t={tSafe} />,
      },
      {
        id: "assignee",
        header: tSafe("customers.tasks.columns.assignee", "Given to"),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        hidden: who !== "everyone",
        cell: (row) => <span className="text-sm">{row.assigneeName}</span>,
      },
      {
        id: "branch",
        header: tSafe("customers.tasks.columns.branch", "Branch"),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
        cell: (row) => <span className="text-muted-foreground text-sm">{row.locationName ?? "—"}</span>,
      },
      {
        id: "status",
        header: tSafe("customers.tasks.columns.status", "Status"),
        className: "w-[110px]",
        cell: (row) => <TaskStatusBadge status={row.status} t={tSafe} />,
      },
    ],
    [locale, tSafe, today, who],
  );

  const rowActions = (row: CustomerTaskView): DataTableAction[] => [
    ...(row.canClose
      ? [
          { id: "done", label: tSafe("customers.tasks.markDone", "Mark done"), icon: <CircleCheck className="h-4 w-4" />, onClick: () => void closeTask(row, "done") },
          { id: "cancel", label: tSafe("customers.tasks.cancel", "Cancel follow-up"), icon: <Ban className="h-4 w-4" />, onClick: () => void closeTask(row, "cancelled") },
        ]
      : []),
    { id: "customer", label: tSafe("customers.tasks.openCustomer", "Open the customer"), icon: <UserRound className="h-4 w-4" />, href: `/customers/${row.customerId}` },
  ];

  const emptyMessage =
    status === "open" || status === "overdue"
      ? who === "mine"
        ? tSafe("customers.tasks.emptyMine", "Nothing to follow up. Add a follow-up from a customer's page, under Follow-ups.")
        : tSafe("customers.tasks.emptyEveryone", "Nobody has a follow-up waiting here.")
      : tSafe("customers.tasks.emptyFiltered", "No follow-ups match these filters.");

  return (
    <div className="flex flex-col gap-6" data-testid="follow-ups-content">
      <PageHeader
        title={who === "mine" ? tSafe("customers.tasks.myTitle", "My follow-ups") : tSafe("customers.tasks.title", "Follow-ups")}
        description={tSafe(
          "customers.tasks.description",
          "Calls and visits to make to customers. Each is given to one person, who hears of it on the day it is due.",
        )}
      />
      {canAssign ? (
        <Tabs
          value={who}
          onValueChange={(value) => {
            setWho(value as Who);
            setPage(1);
          }}
        >
          <TabsList>
            <TabsTrigger value="mine" data-testid="follow-ups-mine">
              {tSafe("customers.tasks.who.mine", "My tasks")}
            </TabsTrigger>
            <TabsTrigger value="everyone" data-testid="follow-ups-everyone">
              {tSafe("customers.tasks.who.everyone", "Everyone's tasks")}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      <StatStrip data-testid="follow-ups-figures">
        <StatStripCell label={tSafe("customers.tasks.figures.open", "Open")} value={data.counts.open.toLocaleString(locale)} strong />
        <StatStripCell
          label={tSafe("customers.tasks.figures.overdue", "Late")}
          value={data.counts.overdue.toLocaleString(locale)}
          tone={data.counts.overdue > 0 ? "rose" : undefined}
        />
        <StatStripCell label={tSafe("customers.tasks.figures.dueToday", "Due today")} value={data.counts.dueToday.toLocaleString(locale)} />
        <StatStripCell label={tSafe("customers.tasks.figures.doneRecently", "Done, last 30 days")} value={data.counts.doneRecently.toLocaleString(locale)} />
      </StatStrip>
      <DataTable
        data={data.items}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        loadingMode="rows"
        tabs={tabs}
        activeTab={status}
        onTabChange={(tab) => {
          setStatus(tab as CustomerTaskFilter);
          setPage(1);
        }}
        tabsVariant="underline"
        filters={filters}
        filterValues={filterValues}
        onFilterChange={(id, value) => {
          setFilterValues((current) => ({ ...current, [id]: value }));
          setPage(1);
        }}
        filtersVariant="dropdown"
        appearance="commerce"
        rowActions={rowActions}
        rowActionsHeader={tSafe("customers.tasks.columns.actions", "Actions")}
        pagination={{ page, pageSize: PAGE_SIZE, total: data.total, totalPages: Math.max(1, Math.ceil(data.total / PAGE_SIZE)) }}
        onPageChange={setPage}
        emptyMessage={emptyMessage}
        emptyIcon={<ListTodo className="h-10 w-10" />}
      />
    </div>
  );
}
