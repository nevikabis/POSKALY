"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Circle } from "@/components/icons/i/circle";
import { Info } from "@/components/icons/i/info";
import { Mail } from "@/components/icons/i/mail";
import { MessageSquareText } from "@/components/icons/i/message-square-text";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DataTable,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { WarningBanner } from "@/components/ui/warning-banner";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { StuckEmailsBanner } from "@/components/settings/sections/email/stuck-emails-banner";
import { useEmailQueueHealth } from "@/components/settings/sections/email/use-email-queue";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { DeliveryLogList, DeliveryLogRow } from "@/lib/notifications/delivery-logs";
import { cn } from "@/lib/utils";
import { categoryKey, humanizeCategory } from "./delivery-log-labels";

const ENDPOINT = {
  email: "/api/settings/email-deliveries",
  sms: "/api/settings/sms-deliveries",
} as const;

/** Sent is neutral; green only for a text the carrier confirmed. */
const BADGE_CLASS: Record<string, string> = {
  delivered: "bg-status-success-soft text-status-success-ink",
  sent: "bg-status-neutral-soft text-status-neutral-ink",
  failed: "bg-status-danger-soft text-status-danger-ink",
  undelivered: "bg-status-danger-soft text-status-danger-ink",
  queued: "bg-status-warning-soft text-status-warning-ink",
  sending: "bg-status-warning-soft text-status-warning-ink",
  retrying: "bg-status-warning-soft text-status-warning-ink",
  cancelled: "bg-muted text-muted-foreground",
};

const STATUS_FALLBACK: Record<string, string> = {
  queued: "Queued",
  sending: "Sending",
  retrying: "Retrying",
  sent: "Sent",
  delivered: "Delivered",
  undelivered: "Undelivered",
  failed: "Failed",
  cancelled: "Cancelled",
};

function isFailed(status: string) {
  return status === "failed" || status === "undelivered";
}

/**
 * Settings → Email → Delivery log and Settings → SMS → Delivery log: what went
 * out, what the provider (and for a text, the carrier) said, and a resend for
 * what did not. The tabs carry counts taken over the same date range and
 * search as the table under them. The page's server component fetches the
 * rows (`lib/notifications/delivery-logs.ts`); every control is a navigation.
 */
export function DeliveryLogTable({ list: data }: { list: DeliveryLogList }) {
  const { kind } = data;
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const list = useListNavigation<DeliveryLogRow>({
    items: data.items,
    pagination: { page: data.page, limit: data.limit, total: data.total, totalPages: data.totalPages },
    tabParam: "group",
    filterIds: ["range"],
    defaultPageSize: 10,
  });

  const formatDate = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    return (value: string) => format.format(new Date(value));
  }, [locale]);

  const statusLabel = (status: string) =>
    tSafe(`deliveryLogs.status.${status}`, STATUS_FALLBACK[status] ?? humanizeCategory(status));
  const categoryLabel = (category: string) => tSafe(categoryKey(category), humanizeCategory(category));

  const badge = (status: string) => {
    const label = statusLabel(status);
    return (
      <span
        title={label}
        data-status={status}
        className={cn(
          "inline-flex max-w-full items-center gap-1.5 rounded-sm px-2 py-1 text-xs leading-4 font-medium",
          BADGE_CLASS[status] ?? BADGE_CLASS.cancelled,
        )}
      >
        <Circle aria-hidden className="size-2 shrink-0 fill-current stroke-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  };

  /** What is unusual about a row: the error, the try it is on, a split text. */
  const noteFor = (row: DeliveryLogRow) => {
    if (isFailed(row.status) && row.lastError) {
      return { text: row.lastError, className: "text-destructive" };
    }
    if (row.status === "retrying") {
      const values = { attempt: row.attempts, max: row.maxAttempts };
      return {
        text: row.lastError
          ? tSafe("deliveryLogs.tryOfError", "Try {attempt} of {max} · {error}", { ...values, error: row.lastError })
          : tSafe("deliveryLogs.tryOf", "Try {attempt} of {max}", values),
        className: "text-status-warning-ink",
      };
    }
    if (row.segments) {
      return {
        text: tSafe("deliveryLogs.billedAs", "Billed as {count} texts", { count: row.segments }),
        className: "text-muted-foreground",
      };
    }
    return null;
  };

  // Bumped after a resend, so the stuck emails' warning reads the outbox again.
  const [healthKey, setHealthKey] = useState(0);
  const refresh = () => {
    list.refetch();
    setHealthKey((key) => key + 1);
  };

  const resendOne = async (row: DeliveryLogRow) => {
    setBusy(true);
    try {
      await apiClient.post(`${ENDPOINT[kind]}/${row.id}/retry`);
      toast.success(
        kind === "email"
          ? tSafe("deliveryLogs.email.resent", "Email sent to {to}", { to: row.to })
          : tSafe("deliveryLogs.sms.resent", "Text sent to {to}", { to: row.to }),
      );
    } catch (error) {
      toast.error(describeApiError(error, tSafe("deliveryLogs.resendFailed", "It could not be sent. See the error in the log.")));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const resendAllFailed = async () => {
    setBusy(true);
    try {
      const result = await apiClient.post<{ queued: number }>(ENDPOINT[kind], {
        action: "retry_failed",
        range: list.filters.range ?? "all",
        ...(list.search.trim() ? { search: list.search.trim() } : {}),
      });
      toast.success(
        tSafe("deliveryLogs.queuedForRetry", "{count} queued to be sent again", { count: result?.queued ?? 0 }),
      );
    } catch (error) {
      toast.error(describeApiError(error, tSafe("deliveryLogs.actionFailed", "That did not work. Try again.")));
    } finally {
      setBusy(false);
      setConfirmAll(false);
      refresh();
    }
  };

  const notReadyHint =
    kind === "email"
      ? tSafe("deliveryLogs.email.notReadyHint", "Set up a mail server first")
      : tSafe("deliveryLogs.sms.notReadyHint", "Verify the SMS sender first");

  const columns: DataTableColumn<DeliveryLogRow>[] = [
    {
      id: "message",
      header: kind === "email" ? tSafe("deliveryLogs.columns.email", "Email") : tSafe("deliveryLogs.columns.text", "Text"),
      cell: (row) => {
        const note = noteFor(row);
        return (
          <div className="w-[11rem] min-w-0 sm:w-[16rem] lg:w-[20rem]">
            <div className="truncate font-medium tabular-nums" title={row.to}>
              {row.to}
            </div>
            <div className={cn("truncate text-sm", kind === "sms" && "text-muted-foreground")} title={row.summary}>
              {row.summary || "—"}
            </div>
            {note ? (
              <div className={cn("mt-0.5 line-clamp-2 text-xs break-words", note.className)} title={note.text}>
                {note.text}
              </div>
            ) : null}
            {/* Narrow screens: the columns that are hidden, under the message. */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground lg:hidden">
              <span className="sm:hidden">{badge(row.status)}</span>
              <span className="md:hidden">{categoryLabel(row.category)}</span>
              <span>{formatDate(row.createdAt)}</span>
            </div>
          </div>
        );
      },
    },
    {
      id: "category",
      header: tSafe("deliveryLogs.columns.category", "Category"),
      cell: (row) => <span className="text-sm">{categoryLabel(row.category)}</span>,
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    {
      id: "status",
      header: tSafe("deliveryLogs.columns.status", "Status"),
      cell: (row) => badge(row.status),
      className: "hidden sm:table-cell",
      headerClassName: "hidden sm:table-cell",
    },
    {
      id: "attempts",
      header: tSafe("deliveryLogs.columns.attempts", "Attempts"),
      cell: (row) => (
        <span className="text-sm tabular-nums">
          {tSafe("deliveryLogs.attemptsOf", "{attempts} of {max}", { attempts: row.attempts, max: row.maxAttempts })}
        </span>
      ),
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
    },
    {
      id: "createdAt",
      header: tSafe("deliveryLogs.columns.date", "Date"),
      cell: (row) => (
        <div className="text-sm whitespace-nowrap">
          <div>{formatDate(row.createdAt)}</div>
          {row.sentAt ? (
            <div className="text-xs text-muted-foreground">
              {tSafe("deliveryLogs.sentAt", "Sent {date}", { date: formatDate(row.sentAt) })}
            </div>
          ) : null}
        </div>
      ),
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
    },
  ];

  // The count rides in the label: the stacked toolbar draws a tab's label only.
  // All repeats no total — it is the sum of the others and what was cancelled.
  // A zero is left out, so four tabs fit a phone.
  const counted = (label: string, count: number) =>
    count > 0 ? tSafe("deliveryLogs.tabWithCount", "{label} ({count})", { label, count }) : label;
  const tabs: DataTableTab[] = [
    { id: "all", label: tSafe("deliveryLogs.tabs.all", "All") },
    { id: "sent", label: counted(tSafe("deliveryLogs.tabs.sent", "Sent"), data.counts.sent) },
    { id: "failed", label: counted(tSafe("deliveryLogs.tabs.failed", "Failed"), data.counts.failed) },
    { id: "waiting", label: counted(tSafe("deliveryLogs.tabs.waiting", "Waiting"), data.counts.waiting) },
  ];

  // The lists' Date filter: a named period or two picked days, counted on the business's calendar by the server.
  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(data.now)), [data.now, locale, tSafe]);
  const filters: DataTableFilter[] = [
    {
      id: "range",
      label: tSafe("deliveryLogs.rangeLabel", "Date"),
      type: "date",
      date: { locale, ...datePicker, maxDate: new Date(data.now) },
    },
  ];

  // One header: the page's own title and line sit on the table. The way back is the breadcrumb.
  const header = buildAdminCommerceTableHeader({
    title:
      kind === "email"
        ? tSafe("deliveryLogs.email.title", "Email delivery log")
        : tSafe("deliveryLogs.sms.title", "SMS delivery log"),
  });

  // What the Failed tab shows, every page of it.
  const toolbarActions: DataTableAction[] =
    list.activeTab === "failed" && data.counts.failed > 0
      ? [
          {
            id: "resend-all",
            label: tSafe("deliveryLogs.resendAll", "Resend all ({count})", { count: data.counts.failed }),
            icon: <RotateCcw className="h-4 w-4" />,
            variant: "outline",
            disabled: busy || !data.ready,
            onClick: () => setConfirmAll(true),
          },
        ]
      : [];

  const rowActions = (row: DeliveryLogRow): DataTableAction[] =>
    row.canResend
      ? [
          {
            id: "resend",
            label: tSafe("deliveryLogs.resend", "Resend now"),
            icon: <RotateCcw className="h-4 w-4" />,
            disabled: busy || !data.ready,
            hint: data.ready ? undefined : notReadyHint,
            onClick: () => void resendOne(row),
          },
        ]
      : [];

  const filtered = list.search.trim() !== "" || (list.filters.range ?? "all") !== "all" || list.activeTab !== "all";
  const EmptyIcon = kind === "email" ? Mail : MessageSquareText;

  return (
    <div className="space-y-4">
      {kind === "email" ? <StuckEmailsWarning key={healthKey} onCancelled={refresh} /> : null}

      {!data.ready ? (
        <WarningBanner
          title={
            kind === "email"
              ? tSafe("deliveryLogs.email.notReadyTitle", "Email is not set up")
              : tSafe("deliveryLogs.sms.notReadyTitle", "Texts are not being sent")
          }
        >
          {kind === "email"
            ? tSafe(
                "deliveryLogs.email.notReady",
                "No mail server is set up, so nothing can be sent or resent. Set one up in Settings → Email.",
              )
            : tSafe(
                "deliveryLogs.sms.notReady",
                "The SMS sender is not verified, so no text is sent or resent. Send a test message from Settings → SMS first.",
              )}
        </WarningBanner>
      ) : null}

      {kind === "sms" && data.ready && data.receipts === false ? (
        <WarningBanner icon={Info}>
          {tSafe(
            "deliveryLogs.sms.noReceipts",
            "Twilio can only report back whether a text was delivered to a public https address, so texts stay at Sent here.",
          )}
        </WarningBanner>
      ) : null}

      <DataTable
        data={list.items}
        columns={columns}
        keyField="id"
        isLoading={list.isLoading}
        loadingMode="rows"
        title={header.title}
        description={
          kind === "email"
            ? tSafe("deliveryLogs.email.descriptionShort", "Every email sent, and why one failed. A failed email can be sent again.")
            : tSafe("deliveryLogs.sms.descriptionShort", "Every text sent, and why one failed. A failed text can be sent again, and is billed again.")
        }
        tabs={tabs}
        activeTab={list.activeTab}
        onTabChange={list.handleTabChange}
        actions={header.actions}
        searchable
        searchPlaceholder={
          kind === "email"
            ? tSafe("deliveryLogs.email.searchPlaceholder", "Search by address, subject or category")
            : tSafe("deliveryLogs.sms.searchPlaceholder", "Search by number, text or category")
        }
        searchValue={list.search}
        onSearchChange={list.handleSearchChange}
        filters={filters}
        filterValues={list.filters}
        onFilterChange={list.handleFilterChange}
        toolbarActions={toolbarActions}
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        pagination={list.pagination}
        onPageChange={list.handlePageChange}
        onPageSizeChange={list.handlePageSizeChange}
        rowActions={rowActions}
        rowActionsHeader={tSafe("deliveryLogs.columns.actions", "Actions")}
        // One action, shown where it is: a menu for it would hide it.
        rowActionsVariant="inline-soft"
        emptyIcon={<EmptyIcon className="h-8 w-8" />}
        emptyMessage={
          filtered
            ? tSafe("deliveryLogs.noMatch", "Nothing matches these filters.")
            : kind === "email"
              ? tSafe("deliveryLogs.email.empty", "No emails yet")
              : tSafe("deliveryLogs.sms.empty", "No texts yet")
        }
        emptyDescription={filtered ? undefined : tSafe("deliveryLogs.emptyHint", "They appear here as they are sent.")}
        // The table starts at the page's edge, in line with the banners above it. Phone width: the stacked
        // toolbar's tab row (its only `gap-5`) closer together, so All, Sent,
        // Failed and Waiting with their counts fit a 360px screen.
        className="max-sm:[&_.gap-5]:gap-3"
      />

      <ConfirmDialog
        open={confirmAll}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmAll(false);
        }}
        onConfirm={() => void resendAllFailed()}
        type="question"
        title={tSafe("deliveryLogs.resendAllTitle", "Resend {count} failed?", { count: data.counts.failed })}
        description={
          kind === "email"
            ? tSafe(
                "deliveryLogs.email.resendAllDescription",
                "They are queued and go out with the next run of the retry job, every 5 minutes. An email whose content is no longer kept is skipped.",
              )
            : tSafe(
                "deliveryLogs.sms.resendAllDescription",
                "They are queued and go out with the next run of the retry job, every 5 minutes. Every text is billed again.",
              )
        }
        confirmText={tSafe("deliveryLogs.resendAllConfirm", "Resend")}
        cancelText={tSafe("deliveryLogs.cancel", "Cancel")}
        loading={busy}
      />
    </div>
  );
}

/**
 * Settings → Email's warning that waiting emails are not being retried, with
 * its "cancel them" (`/api/settings/email-queue`). Email only: the SMS log
 * never reads the email outbox's health.
 */
function StuckEmailsWarning({ onCancelled }: { onCancelled: () => void }) {
  const { health } = useEmailQueueHealth();
  return <StuckEmailsBanner health={health} onCancelled={onCancelled} />;
}
