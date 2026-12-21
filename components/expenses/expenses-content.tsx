"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Download } from "@/components/icons/i/download";
import { Eye } from "@/components/icons/i/eye";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Paperclip } from "@/components/icons/i/paperclip";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Repeat } from "@/components/icons/i/repeat";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Wallet } from "@/components/icons/i/wallet";
import { DataTable, DateCell, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { ExpenseFormDialog } from "@/components/expenses/expense-form-dialog";
import { ExpenseSettleDialog } from "@/components/expenses/expense-settle-dialog";
import { ExpenseVoidDialog } from "@/components/expenses/expense-void-dialog";
import {
  EXPENSE_FORM_OPTIONS_API,
  EXPENSES_API,
  formatDay,
  isVersionConflict,
  newRequestKey,
  useExpenseLabels,
  type ExpenseCategoryOption,
  type ExpenseFormOptions,
  type ExpenseListRow,
  type ExpenseListView,
  type ExpenseView,
} from "@/components/expenses/expense-types";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { businessDay } from "@/lib/dates/business-time";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { expenseReceiptViewUrl } from "@/lib/expenses/expense-receipts";
import { cn } from "@/lib/utils";

type OpenMode = "edit" | "view" | "settle" | "void";

/**
 * Accounting → Expenses: what the business spent that nothing else records.
 *
 * Every other money screen reports something the system already knows. This
 * is where a person tells it something, which is why the form asks for a
 * date rather than assuming today, and why the total under the table is the
 * server's, over the whole filter, never a sum of the rows on screen.
 */
export function ExpensesContent({
  data,
  pagination,
  sum,
  view,
  outstanding,
  categories,
  branches,
  timezone,
  closedThrough,
  canWrite,
  canReverse,
  now,
}: {
  data: ExpenseListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** Σ of the active expenses the whole filter matches. */
  sum: number;
  /** The tab the page resolved. */
  view: ExpenseListView;
  /** Bills still owed across all time, whatever the filter says. */
  outstanding: { amount: number; count: number };
  /** Every category, switched-off ones too (the filter, and the names of bank charges). */
  categories: ExpenseCategoryOption[];
  branches: Array<{ _id: string; name: string }>;
  /** The business's timezone: what "today" means. */
  timezone: string;
  /** The last closed business day, or null. */
  closedThrough: string | null;
  canWrite: boolean;
  /** Money review gap 1: may void, undo a payment, or change a recorded expense's money (`accounting.reverse`). */
  canReverse: boolean;
  now: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const money = useMoney();
  const { confirm } = useConfirmation();
  const { categoryName, accountLabel } = useExpenseLabels();

  const list = useListNavigation<ExpenseListRow>({
    items: data,
    pagination,
    tabParam: "view",
    filterIds: ["category", "location", "date"],
    defaultSortBy: "day",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });
  const refresh = list.refetch;

  const [options, setOptions] = useState<ExpenseFormOptions | null>(null);
  const optionsRef = useRef<ExpenseFormOptions | null>(null);
  const [today, setToday] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [formExpense, setFormExpense] = useState<ExpenseView | null>(null);
  const [formReadOnly, setFormReadOnly] = useState(false);
  const [settling, setSettling] = useState<ExpenseView | null>(null);
  const [voiding, setVoiding] = useState<ExpenseView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openingCreate, setOpeningCreate] = useState(false);

  const categoriesById = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories]);
  const categoryOf = useCallback(
    (row: Pick<ExpenseListRow, "category">) => categoryName(categoriesById.get(row.category.id) ?? row.category),
    [categoriesById, categoryName],
  );

  /** What the form offers, read fresh each time a form opens (the last answer stands in when that fails). */
  const loadOptions = useCallback(async () => {
    try {
      const next = await apiClient.get<ExpenseFormOptions>(EXPENSE_FORM_OPTIONS_API);
      optionsRef.current = next;
      setOptions(next);
      return next;
    } catch (error) {
      if (optionsRef.current) return optionsRef.current;
      throw error;
    }
  }, []);

  const fetchExpense = useCallback(async (id: string) => (await apiClient.get<{ expense: ExpenseView }>(`${EXPENSES_API}/${id}`)).expense, []);

  const openCreate = useCallback(async () => {
    setOpeningCreate(true);
    try {
      const next = await loadOptions();
      setToday(businessDay(new Date(), next.timezone || timezone));
      setFormExpense(null);
      setFormReadOnly(false);
      setFormOpen(true);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("expenses.list.formFailed", "The form could not be opened")));
    } finally {
      setOpeningCreate(false);
    }
  }, [loadOptions, timezone, tSafe]);

  const openExpense = useCallback(
    async (id: string, mode: OpenMode) => {
      setBusyId(id);
      try {
        const [expense, next] = await Promise.all([fetchExpense(id), mode === "void" ? Promise.resolve(optionsRef.current) : loadOptions()]);
        setToday(businessDay(new Date(), next?.timezone || timezone));
        if (mode === "settle") {
          if (expense.status !== "active" || !expense.unpaid) {
            toast.info(tSafe("expenses.list.alreadyPaid", "{number} is already paid", { number: expense.number }));
            refresh();
            return;
          }
          setSettling(expense);
        } else if (mode === "void") {
          if (expense.status !== "active") {
            toast.info(tSafe("expenses.list.alreadyVoid", "{number} is already void", { number: expense.number }));
            refresh();
            return;
          }
          setVoiding(expense);
        } else {
          setFormExpense(expense);
          setFormReadOnly(mode === "view" || !canWrite || expense.status !== "active");
          setFormOpen(true);
        }
      } catch (error) {
        toast.error(describeApiError(error, tSafe("expenses.list.openFailed", "The expense could not be opened")));
      } finally {
        setBusyId(null);
      }
    },
    [canWrite, fetchExpense, loadOptions, refresh, timezone, tSafe],
  );

  /** After someone else saved it: the expense as it is now, in the dialog that refused the write. */
  const reloadInto = useCallback(
    async (id: string, apply: (expense: ExpenseView) => void) => {
      try {
        apply(await fetchExpense(id));
        refresh();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("expenses.list.openFailed", "The expense could not be opened")));
      }
    },
    [fetchExpense, refresh, tSafe],
  );

  const markUnpaid = useCallback(
    async (row: ExpenseListRow) => {
      setBusyId(row.id);
      let expense: ExpenseView;
      try {
        // The options too, for the account names (not needed to go on).
        [expense] = await Promise.all([fetchExpense(row.id), loadOptions().catch(() => null)]);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("expenses.list.openFailed", "The expense could not be opened")));
        setBusyId(null);
        return;
      }
      setBusyId(null);
      if (expense.status !== "active" || expense.unpaid) {
        refresh();
        return;
      }
      const settlement = expense.settlement;
      // A system account (cash on hand, the bank) reads translated: the options carry its key.
      const accountOf = (account: { id: string; code: string; name: string }) =>
        optionsRef.current?.accounts.find((row) => row.id === account.id) ?? account;
      const ok = await confirm({
        title: tSafe("expenses.unpay.title", "Mark as not paid?"),
        description: settlement
          ? tSafe("expenses.unpay.settledDescription", "The payment recorded on {date} from {account} is reversed, and the bill is owed again.", {
              date: formatDay(settlement.paidDay, locale),
              account: accountLabel(accountOf(settlement.account)),
            })
          : tSafe(
              "expenses.unpay.paidDescription",
              "It was entered as paid from {account}. That payment is taken off the account, and the bill is owed until it is marked paid.",
              { account: expense.paidAccount ? accountLabel(accountOf(expense.paidAccount)) : "" },
            ),
        confirmText: tSafe("expenses.unpay.confirm", "Mark as not paid"),
        cancelText: tSafe("expenses.cancel", "Cancel"),
      });
      if (!ok) return;
      setBusyId(row.id);
      try {
        const headers = { "Idempotency-Key": newRequestKey("expense-unpay") };
        if (settlement) {
          await apiClient.request("DELETE", `${EXPENSES_API}/${expense.id}/settle`, { version: expense.version }, { headers });
        } else {
          await apiClient.patch(`${EXPENSES_API}/${expense.id}`, { version: expense.version, paidAccountId: null }, { headers });
        }
        toast.success(tSafe("expenses.unpay.done", "{number} marked as not paid", { number: expense.number }));
        refresh();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("expenses.unpay.failed", "It was not marked as not paid")));
        if (isVersionConflict(error)) refresh();
      } finally {
        setBusyId(null);
      }
    },
    [accountLabel, confirm, fetchExpense, loadOptions, locale, refresh, tSafe],
  );

  const addCategory = useCallback(
    (category: ExpenseCategoryOption) => {
      const current = optionsRef.current;
      if (current) {
        const next = { ...current, categories: [...current.categories.filter((row) => row.id !== category.id), category].sort((a, b) => a.code.localeCompare(b.code)) };
        optionsRef.current = next;
        setOptions(next);
      }
      // The list's category filter learns of it too.
      refresh();
    },
    [refresh],
  );

  const paymentStatus = useCallback(
    (row: ExpenseListRow) =>
      row.status === "void" ? (
        <StatusBadge domain="sale" state="voided" look="cell" label={tSafe("expenses.status.void", "Void")} />
      ) : row.unpaid ? (
        <StatusBadge domain="payment" state="unpaid" look="cell" label={tSafe("expenses.notPaidYet", "Not paid yet")} />
      ) : (
        <StatusBadge domain="payment" state="paid" look="cell" label={tSafe("expenses.status.paid", "Paid")} />
      ),
    [tSafe],
  );

  /** Which row is a repeating template, and which a copy it made: shown under its description. */
  const scheduleBadge = useCallback(
    (row: ExpenseListRow) =>
      row.recurring === "copy" ? (
        <Badge variant="neutral" className="gap-1">
          <CalendarClock className="size-3" />
          {tSafe("expenses.list.copyBadge", "Auto")}
        </Badge>
      ) : row.recurring === "template" ? (
        <Badge variant="neutral" className="gap-1">
          <Repeat className="size-3" />
          {tSafe("expenses.list.templateBadge", "Repeats")}
        </Badge>
      ) : null,
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<ExpenseListRow>[]>(
    () => [
      {
        id: "day",
        sortable: true,
        header: tSafe("expenses.fields.date", "Date"),
        cell: (row) => (
          <span className="whitespace-nowrap text-sm tabular-nums">
            <DateCell date={dayToLocalDate(row.day)} />
          </span>
        ),
        className: "w-[120px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "expense",
        header: tSafe("expenses.list.expense", "Expense"),
        cell: (row) => (
          <div className="min-w-0 max-w-[12.5rem] sm:max-w-[22rem] lg:max-w-[28rem]">
            <p className={cn("truncate font-medium", row.status === "void" && "text-muted-foreground line-through")}>{row.description}</p>
            {/* On its own line, so a long description cannot truncate the badge away with it. */}
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
              {scheduleBadge(row)}
              <span className="font-mono">{row.number}</span>
              {row.payee ? <span className="min-w-0 truncate">· {row.payee}</span> : null}
            </div>
            {/* A phone has no room for the other columns: the date, category and payment come along here. */}
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground md:hidden">
              <DateCell date={dayToLocalDate(row.day)} />
              <span className="min-w-0 truncate">· {categoryOf(row)}</span>
              <span>·</span>
              {paymentStatus(row)}
            </div>
          </div>
        ),
      },
      {
        id: "category",
        header: tSafe("expenses.fields.category", "Category"),
        cell: (row) => (
          <Badge variant="neutral" className="max-w-[12rem] truncate font-normal">
            {categoryOf(row)}
          </Badge>
        ),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "branch",
        header: tSafe("expenses.fields.branch", "Branch"),
        cell: (row) => <span className="text-sm text-muted-foreground">{row.location?.name ?? tSafe("expenses.headOfficeShort", "Head office")}</span>,
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "payment",
        role: "status",
        header: tSafe("expenses.list.payment", "Payment"),
        cell: (row) => paymentStatus(row),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        // The evidence behind a number, reachable without opening the row.
        id: "receipt",
        // Left out while no row of the page has a receipt; it stays in the Columns menu.
        hideWhenEmpty: (row) => !row.hasReceipt,
        header: tSafe("expenses.fields.receipt", "Receipt"),
        cell: (row) =>
          row.hasReceipt ? (
            <a
              href={expenseReceiptViewUrl(row.id)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-action-ink hover:underline"
              onClick={(event) => event.stopPropagation()}
            >
              <Paperclip className="size-3.5" />
              {tSafe("expenses.list.viewReceipt", "View")}
            </a>
          ) : (
            <span className="text-sm text-muted-foreground/50">—</span>
          ),
        className: "hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
      {
        id: "amount",
        role: "money",
        sortable: true,
        header: tSafe("expenses.fields.amount", "Amount"),
        cell: (row) => (
          <span className={cn("whitespace-nowrap font-semibold tabular-nums", row.status === "void" && "font-normal text-muted-foreground line-through")}>
            {money(row.amount)}
          </span>
        ),
        className: "text-end",
        headerClassName: "text-end",
      },
    ],
    [categoryOf, money, paymentStatus, scheduleBadge, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: tSafe("expenses.tabs.all", "All") },
      { id: "unpaid", label: tSafe("expenses.tabs.unpaid", "Not paid yet") },
      { id: "templates", label: tSafe("expenses.tabs.templates", "Repeating") },
      { id: "void", label: tSafe("expenses.tabs.void", "Void") },
    ],
    [tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "category",
        label: tSafe("expenses.fields.category", "Category"),
        type: "select",
        options: [
          { label: tSafe("expenses.filters.allCategories", "All categories"), value: "all" },
          ...categories.map((category) => ({
            label: category.isActive ? categoryName(category) : tSafe("expenses.form.categoryOff", "{name} (switched off)", { name: categoryName(category) }),
            value: category.id,
          })),
        ],
      },
      ...(branches.length > 1
        ? [
            {
              id: "location",
              label: tSafe("expenses.fields.branch", "Branch"),
              type: "select" as const,
              options: [
                { label: tSafe("expenses.filters.allBranches", "All branches"), value: "all" },
                ...branches.map((branch) => ({ label: branch.name, value: branch._id })),
              ],
            },
          ]
        : []),
      {
        id: "date",
        label: tSafe("expenses.fields.date", "Date"),
        type: "date",
        date: { locale, ...datePicker, maxDate: new Date(now) },
      },
    ],
    [branches, categories, categoryName, datePicker, locale, now, tSafe],
  );

  // Gap 3: the file is the list as filtered here (tab, search, category, branch, days), every page of it.
  const searchParams = useSearchParams();
  const exportQuery = useMemo(() => {
    const params: Record<string, string> = {};
    for (const key of ["view", "search", "category", "location", "date"]) {
      const value = searchParams.get(key);
      if (value && value !== "all") params[key] = value;
    }
    return params;
  }, [searchParams]);
  const { busy: exporting, download } = useReportDownload(`${EXPENSES_API}/export`, exportQuery);

  const tableHeader = buildAdminCommerceTableHeader({
    title: tSafe("expenses.title", "Expenses"),
    importExportAction: {
      id: "export",
      label: exporting ? tSafe("accounting.statements.downloading", "Preparing the file…") : tSafe("admin.productsDataTable.actions.export", "Export"),
      icon: <Download className="h-4 w-4" />,
      variant: "outline",
      disabled: exporting !== null || pagination.total === 0,
      items: [
        { id: "export-csv", label: tSafe("accounting.statements.downloadCsv", "CSV"), icon: <Download className="h-4 w-4" />, onClick: () => void download("csv") },
        { id: "export-pdf", label: tSafe("accounting.statements.downloadPdf", "PDF"), icon: <FileText className="h-4 w-4" />, onClick: () => void download("pdf") },
      ],
    },
  });
  /** Gap 1: why an undo is off for someone who records expenses but does not reverse entries. */
  const reverseHint = tSafe("expenses.actions.needsReverse", "Only someone who can reverse entries may do this");

  const rowActions = (row: ExpenseListRow): DataTableAction[] => {
    const busy = busyId === row.id;
    const writable = canWrite && row.status === "active";
    const actions: DataTableAction[] = [
      writable
        ? { id: "edit", label: tSafe("expenses.actions.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => void openExpense(row.id, "edit"), disabled: busy, next: !row.unpaid }
        : { id: "view", label: tSafe("expenses.actions.view", "View"), icon: <Eye className="h-4 w-4" />, onClick: () => void openExpense(row.id, "view"), disabled: busy, next: true },
    ];
    if (writable && row.unpaid) {
      // B4: a bill still owed has its next step in sight: pay it.
      actions.push({
        id: "mark-paid",
        label: tSafe("expenses.actions.markPaid", "Mark as paid"),
        icon: <CheckCircle2 className="h-4 w-4" />,
        onClick: () => void openExpense(row.id, "settle"),
        disabled: busy,
        next: true,
      });
    }
    if (writable && row.paid) {
      actions.push({
        id: "mark-unpaid",
        label: tSafe("expenses.actions.markUnpaid", "Mark as not paid"),
        icon: <RotateCcw className="h-4 w-4" />,
        onClick: () => void markUnpaid(row),
        // Gap 1: undoing a payment is a reversal.
        disabled: busy || !canReverse,
        ...(canReverse ? {} : { hint: reverseHint }),
      });
    }
    if (row.hasReceipt) {
      actions.push({
        id: "receipt",
        label: tSafe("expenses.actions.viewReceipt", "View receipt"),
        icon: <Paperclip className="h-4 w-4" />,
        onClick: () => window.open(expenseReceiptViewUrl(row.id), "_blank", "noopener,noreferrer"),
      });
    }
    if (writable) {
      actions.push({
        id: "void",
        label: tSafe("expenses.actions.void", "Void"),
        icon: <Ban className="h-4 w-4" />,
        variant: "destructive",
        onClick: () => void openExpense(row.id, "void"),
        // Gap 1: a void reverses everything it posted.
        disabled: busy || !canReverse,
        ...(canReverse ? {} : { hint: reverseHint }),
      });
    }
    return actions;
  };

  const filtered = Boolean(list.search.trim()) || Object.values(list.filters).some((value) => value && value !== "all");
  const emptyMessage = filtered
    ? tSafe("expenses.list.emptyFiltered", "No expenses match these filters")
    : view === "unpaid"
      ? tSafe("expenses.list.emptyUnpaid", "No bills waiting to be paid")
      : view === "templates"
        ? tSafe("expenses.list.emptyTemplates", "Nothing repeats yet. Switch on “Repeats” when you record rent or a salary.")
        : view === "void"
          ? tSafe("expenses.list.emptyVoid", "No voided expenses")
          : tSafe("expenses.list.empty", "No expenses recorded yet. Rent, salaries and advertising are the costs nothing else in the app can see.");

  return (
    <PageShell data-testid="expenses-screen">
      <PageHeader
        title={tSafe("expenses.title", "Expenses")}
        description={tSafe(
          "expenses.subtitle",
          "The costs nothing else records: rent, salaries, advertising. Everything here was typed in by someone, and each one posts to the books.",
        )}
        primary={
          canWrite ? (
            <Button onClick={() => void openCreate()} disabled={openingCreate} data-testid="expense-record">
              {openingCreate ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Plus className="me-1.5 h-4 w-4" />}
              {tSafe("expenses.record", "Record expense")}
            </Button>
          ) : undefined
        }
      />

      {/* What is still owed, whatever the filter: an older bill must not drop out of sight while it waits to be paid. */}
      {outstanding.count > 0 && view !== "unpaid" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-status-warning-line bg-status-warning-soft px-4 py-3 text-small">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Wallet className="size-4 shrink-0 text-status-warning-ink" />
            <span className="font-medium text-status-warning-ink">{tSafe("expenses.outstanding.title", "Bills not yet paid")}</span>
            <span className="tabular-nums text-status-warning-ink">
              {tSafe("expenses.outstanding.amount", "{amount} ({count})", { amount: money(outstanding.amount), count: outstanding.count })}
            </span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => router.push("/accounting/expenses?view=unpaid")}>
            {tSafe("expenses.outstanding.show", "Show them")}
          </Button>
        </div>
      ) : null}

      <DataTable<ExpenseListRow>
        data={list.items}
        columns={columns}
        keyField="id"
        isLoading={list.isLoading}
        // Rows, not the whole table: replacing it would unmount the search box, and its focus, on every reload.
        loadingMode="rows"
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        appearance={tableHeader.appearance}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        toolbarActions={tableHeader.toolbarActions}
        searchable
        searchPlaceholder={tSafe("expenses.list.search", "Search by number, description, payee or reference")}
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
        sortColumn={list.sortBy}
        sortDirection={list.sortOrder}
        onSortChange={list.handleSortChange}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        onRowClick={(row) => void openExpense(row.id, canWrite && row.status === "active" ? "edit" : "view")}
        rowActions={rowActions}
        rowActionsHeader={tSafe("expenses.list.actions", "Actions")}
        rowActionsVariant="dropdown"
        emptyMessage={emptyMessage}
      />

      {/* The filter's total, the server's: every page of it, void expenses left out. */}
      {view !== "void" && pagination.total > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-card border border-border bg-subtle px-4 py-3 text-small" data-testid="expenses-sum">
          <span className="text-ink-2">
            {view === "unpaid" ? tSafe("expenses.list.sumUnpaid", "Still to pay for this filter") : tSafe("expenses.list.sum", "Total for this filter")}
          </span>
          <span className="font-semibold tabular-nums">
            {money(sum)}
            <span className="ms-1.5 text-caption font-normal text-ink-3">
              {tSafe("expenses.list.count", "{count, plural, one {# expense} other {# expenses}}", { count: pagination.total })}
            </span>
          </span>
        </div>
      ) : null}

      {options ? (
        <ExpenseFormDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          editing={formExpense}
          readOnly={formReadOnly}
          options={options}
          today={today}
          closedThrough={closedThrough}
          onSaved={refresh}
          onReload={() => {
            if (formExpense) void reloadInto(formExpense.id, setFormExpense);
          }}
          onCategoryAdded={addCategory}
        />
      ) : null}
      <ExpenseSettleDialog
        expense={settling}
        accounts={options?.accounts ?? []}
        today={today}
        onOpenChange={(open) => {
          if (!open) setSettling(null);
        }}
        onSettled={refresh}
        onReload={() => {
          if (settling) {
            void reloadInto(settling.id, (expense) => {
              if (expense.status === "active" && expense.unpaid) setSettling(expense);
              else setSettling(null);
            });
          }
        }}
      />
      <ExpenseVoidDialog
        expense={voiding}
        onOpenChange={(open) => {
          if (!open) setVoiding(null);
        }}
        onVoided={refresh}
        onReload={() => {
          if (voiding) {
            void reloadInto(voiding.id, (expense) => {
              if (expense.status === "active") setVoiding(expense);
              else setVoiding(null);
            });
          }
        }}
      />
    </PageShell>
  );
}
