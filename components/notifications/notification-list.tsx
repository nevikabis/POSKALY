"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BellRing } from "@/components/icons/i/bell-ring";
import { CheckCheck } from "@/components/icons/i/check-check";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { TabsCount, TABS_LIST_CLASS, TABS_TRIGGER_CLASS } from "@/components/ui/tabs";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import {
  NotificationItem,
  NotificationListSkeleton,
  getNotificationVisual,
  type NotificationRecord,
} from "@/components/notifications/notification-item";
import { apiClient } from "@/lib/api/client";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { withLocalePrefix } from "@/lib/notifications/notification-link";
import { NOTIFICATION_TYPES } from "@/lib/notifications/notification-types";
import { cn } from "@/lib/utils";

type Tab = "all" | "unread" | "archived";
type Action = "read" | "unread" | "archive" | "unarchive";

interface Snapshot {
  notifications: NotificationRecord[];
  counts: { all: number; unread: number; archived: number };
  pagination: { page: number; totalPages: number; total: number };
}

const PAGE_SIZE = 20;

/**
 * Every notification of the signed-in person, a page at a time (N1): the
 * bell's drawer shows the newest; this is the rest, by tab and by kind, with
 * the same row (`NotificationItem`).
 */
export function NotificationList() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [tab, setTab] = useState<Tab>("all");
  const [type, setType] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ tab, page: String(page), limit: String(PAGE_SIZE) });
      if (type) params.set("type", type);
      setData(await apiClient.get<Snapshot>(`/api/notifications?${params}`));
    } catch {
      toast.error(tSafe("notifications.loadFailed", "Could not load the notifications"));
    } finally {
      setLoading(false);
    }
  }, [page, tab, tSafe, type]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (ids: string[], action: Action) => {
    setPending(ids[0]);
    try {
      await apiClient.put("/api/notifications", { ids, action });
      await load();
    } catch {
      toast.error(tSafe("notifications.updateFailed", "Could not update the notification"));
    } finally {
      setPending(undefined);
    }
  };

  const markAll = async () => {
    setBusy(true);
    try {
      await apiClient.put("/api/notifications", { markAll: true });
      await load();
    } catch {
      toast.error(tSafe("notifications.markAllFailed", "Could not mark notifications as read"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setPending(id);
    try {
      await apiClient.delete(`/api/notifications?id=${id}`);
      await load();
    } catch {
      toast.error(tSafe("notifications.deleteFailed", "Could not delete the notification"));
    } finally {
      setPending(undefined);
    }
  };

  const open = async (notification: NotificationRecord) => {
    if (!notification.isRead) await act([notification._id], "read");
    if (!notification.link) return;
    const href = withLocalePrefix(notification.link, locale);
    if (/^https?:\/\//i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
    else window.location.assign(href);
  };

  const counts = data?.counts ?? { all: 0, unread: 0, archived: 0 };
  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: "all", label: tSafe("notifications.tabs.all", "All"), count: counts.all },
    { id: "unread", label: tSafe("notifications.tabs.unread", "Unread"), count: counts.unread },
    { id: "archived", label: tSafe("notifications.tabs.archived", "Archived"), count: counts.archived },
  ];
  const totalPages = data?.pagination.totalPages ?? 1;

  return (
    <div className="space-y-4" data-testid="notification-list">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Owner, 26 Nov 2026: the kit's segmented tabs (ui/tabs.tsx), one scope at a time. */}
        <div className={cn(TABS_LIST_CLASS, "scrollbar-hide justify-start overflow-x-auto")} role="tablist">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              data-state={tab === entry.id ? "active" : "inactive"}
              onClick={() => {
                setTab(entry.id);
                setPage(1);
              }}
              className={cn(TABS_TRIGGER_CLASS, "flex-none")}
            >
              {entry.label}
              <TabsCount>{entry.count}</TabsCount>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="notification-type" className="sr-only">
            {tSafe("notifications.filterType", "Kind")}
          </label>
          <NativeSelect
            id="notification-type"
            className="w-full sm:w-48"
            value={type}
            onChange={(event) => {
              setType(event.target.value);
              setPage(1);
            }}
          >
            <option value="">{tSafe("notifications.allTypes", "Every kind")}</option>
            {NOTIFICATION_TYPES.map((value) => (
              <option key={value} value={value}>
                {tSafe(`notifications.types.${value}`, getNotificationVisual(value).label)}
              </option>
            ))}
          </NativeSelect>
          <Button type="button" variant="outline" onClick={() => void markAll()} disabled={busy || counts.unread === 0}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <CheckCheck className="size-4" />}
            <span className="hidden sm:inline">{tSafe("notifications.markAllRead", "Mark all as read")}</span>
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border bg-card">
        {loading && !data ? (
          <NotificationListSkeleton label={tSafe("notifications.loading", "Loading notifications")} />
        ) : !data || data.notifications.length === 0 ? (
          <EmptyState
            kind={tab === "all" && !type ? "empty" : "filtered"}
            icon={<BellRing />}
            title={tSafe("notifications.empty", "No notifications")}
            description={tab === "all" && !type ? tSafe("notifications.emptyHelp", "Alerts about stock, orders, bills and dues appear here.") : undefined}
            primary={
              tab === "all" && !type ? undefined : (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setTab("all");
                    setType("");
                    setPage(1);
                  }}
                >
                  {tSafe("notifications.clearFilters", "Clear filters")}
                </Button>
              )
            }
            size="sm"
          />
        ) : (
          <div className={cn("divide-y divide-border/30", loading && "opacity-60")}>
            {data.notifications.map((notification) => (
              <NotificationItem
                key={notification._id}
                notification={notification}
                pending={pending === notification._id}
                onOpen={() => void open(notification)}
                onArchive={() => void act([notification._id], notification.isArchived ? "unarchive" : "archive")}
                onDelete={() => void remove(notification._id)}
                tSafe={tSafe}
              />
            ))}
          </div>
        )}
      </div>

      {totalPages > 1 ? (
        <nav className="flex items-center justify-center gap-3" aria-label={tSafe("notifications.pages", "Pages")}>
          <Button type="button" variant="outline" size="icon" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} aria-label={tSafe("notifications.previous", "Previous")}>
            <ChevronLeft className="size-4 rtl:-scale-x-100" />
          </Button>
          <span className="text-sm text-muted-foreground tabular-nums">
            {tSafe("notifications.pageOf", "Page {page} of {pages}", { page, pages: totalPages })}
          </span>
          <Button type="button" variant="outline" size="icon" disabled={page >= totalPages || loading} onClick={() => setPage((value) => value + 1)} aria-label={tSafe("notifications.next", "Next")}>
            <ChevronRight className="size-4 rtl:-scale-x-100" />
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
