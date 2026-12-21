"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Bell } from "@/components/icons/i/bell";
import { BellRing } from "@/components/icons/filled/bell-ring";
import { CheckCheck } from "@/components/icons/i/check-check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { cn } from "@/lib/utils";
import {
  NotificationItem,
  NotificationListSkeleton,
  type NotificationRecord,
} from "@/components/notifications/notification-item";
import { useAppSettings } from "@/stores/app-settings";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { apiClient } from "@/lib/api/client";
import { useLiveResource } from "@/hooks/use-live-resource";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { withLocalePrefix } from "@/lib/notifications/notification-link";
import { PushToggle } from "@/components/notifications/push-toggle";

/**
 * The bell in the header: the signed-in person's notifications, kept current
 * by conditional polling (`useLiveResource`), with a toast for a new arrival.
 * Ported from main-app's drawer without its browser-push and install-the-app
 * panels (no push in v1; the app's install prompt is N1's, in the header).
 * "See all" opens the full list (/notifications).
 */

type TabType = "all" | "unread" | "archived";
type NotificationAction = "read" | "unread" | "archive" | "unarchive";

interface NotificationCounts {
  all: number;
  unread: number;
  archived: number;
}

interface NotificationSnapshot {
  notifications?: NotificationRecord[];
  recentUnreadNotifications?: NotificationRecord[];
  counts?: NotificationCounts;
}

const initialCounts: NotificationCounts = { all: 0, unread: 0, archived: 0 };

const OPEN_EVENT = "posify:notifications-open";

/**
 * Opens the drawer from elsewhere on the page — the sidebar's account menu —
 * without a second copy of it: the one in the header listens for this.
 */
export function openNotificationDrawer() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

// The unread count as the header's drawer last read it, for whatever shows it
// without a bell of its own (the till's account menu), so nothing asks the server twice.
let unreadCount = 0;
const unreadListeners = new Set<() => void>();

function publishUnreadCount(count: number) {
  if (count === unreadCount) return;
  unreadCount = count;
  for (const listener of unreadListeners) listener();
}

function subscribeUnreadCount(listener: () => void) {
  unreadListeners.add(listener);
  return () => {
    unreadListeners.delete(listener);
  };
}

/** The unread notifications the header's drawer knows of (0 until it has read them). */
export function useNotificationUnreadCount(): number {
  return useSyncExternalStore(
    subscribeUnreadCount,
    () => unreadCount,
    () => 0,
  );
}

export function NotificationDrawer({ locale }: { locale: Locale }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>("all");
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [counts, setCounts] = useState<NotificationCounts>(initialCounts);
  const [loadedTab, setLoadedTab] = useState<TabType>();
  const [isMutating, setIsMutating] = useState(false);
  const [pendingNotificationId, setPendingNotificationId] = useState<string>();
  const knownNotificationIdsRef = useRef<Set<string>>(new Set());
  const bootstrappedRef = useRef(false);
  const { rtl } = useAppSettings();

  const isRtl = rtl || (localeConfig[locale]?.direction ?? "ltr") === "rtl";

  // Shared with the account menu, which counts them where there is no bell.
  useEffect(() => {
    publishUnreadCount(counts.unread);
  }, [counts.unread]);

  const tabs = useMemo(
    () =>
      [
        { id: "all", label: tSafe("notifications.tabs.all", "All"), count: counts.all },
        { id: "unread", label: tSafe("notifications.tabs.unread", "Unread"), count: counts.unread },
        { id: "archived", label: tSafe("notifications.tabs.archived", "Archived"), count: counts.archived },
      ] satisfies { id: TabType; label: string; count: number }[],
    [counts, tSafe],
  );

  const rememberNotificationIds = useCallback((items: NotificationRecord[] = []) => {
    for (const item of items) {
      if (item?._id) knownNotificationIdsRef.current.add(item._id);
    }
  }, []);

  const navigateToNotification = useCallback(
    (notification: NotificationRecord) => {
      if (!notification.link) return;
      const href = withLocalePrefix(notification.link, locale);
      setOpen(false);
      if (/^https?:\/\//i.test(href)) {
        window.open(href, "_blank", "noopener,noreferrer");
        return;
      }
      window.location.assign(href);
    },
    [locale],
  );

  const showRealtimeToast = useCallback(
    (notification: NotificationRecord, newCount: number) => {
      const extraText =
        newCount > 1 ? ` ${tSafe("notifications.more", "{count} more new notifications.", { count: newCount - 1 })}` : "";
      toast.info(notification.title, {
        description: `${notification.message}${extraText}`,
        duration: 6500,
        id: `notification-${notification._id}`,
        action: notification.link
          ? { label: tSafe("notifications.view", "View"), onClick: () => navigateToNotification(notification) }
          : undefined,
      });
    },
    [navigateToNotification, tSafe],
  );

  const applyNotificationSnapshot = useCallback(
    (snapshot: NotificationSnapshot, tab: TabType, options: { notifyForNew?: boolean } = {}) => {
      const nextNotifications = Array.isArray(snapshot.notifications) ? snapshot.notifications : [];
      const recentUnreadNotifications = Array.isArray(snapshot.recentUnreadNotifications)
        ? snapshot.recentUnreadNotifications
        : [];
      const alertCandidates =
        recentUnreadNotifications.length > 0 ? recentUnreadNotifications : nextNotifications;
      const newNotifications = alertCandidates.filter(
        (notification) =>
          notification?._id &&
          !knownNotificationIdsRef.current.has(notification._id) &&
          !notification.isRead &&
          !notification.isArchived,
      );

      rememberNotificationIds(nextNotifications);
      rememberNotificationIds(recentUnreadNotifications);
      setNotifications(nextNotifications);
      setCounts(snapshot.counts || initialCounts);
      setLoadedTab(tab);

      if (options.notifyForNew && bootstrappedRef.current && newNotifications.length > 0) {
        showRealtimeToast(newNotifications[0], newNotifications.length);
      }
      bootstrappedRef.current = true;
    },
    [rememberNotificationIds, showRealtimeToast],
  );

  useEffect(() => {
    bootstrappedRef.current = false;
  }, [activeTab]);

  const handleSnapshot = useCallback(
    (snapshot: NotificationSnapshot) => {
      applyNotificationSnapshot(snapshot, activeTab, { notifyForNew: true });
    },
    [activeTab, applyNotificationSnapshot],
  );

  const handleSnapshotError = useCallback(() => {
    setLoadedTab(activeTab);
  }, [activeTab]);

  // Kept current without holding a connection open. `recentUnread=true`
  // because the toast has to fire for an arrival even while the archived tab
  // is open, where the main list cannot contain it. Mutations and the Refresh
  // button both go through `refreshNotifications`, and each is a conditional
  // request: the common "nothing changed" answer costs two indexed reads.
  const { refresh: refreshNotifications, isValidating: isRefreshing } =
    useLiveResource<NotificationSnapshot>(
      `/api/notifications?tab=${activeTab}&limit=20&recentUnread=true`,
      { onData: handleSnapshot, onError: handleSnapshotError },
    );

  useEffect(() => {
    const openDrawer = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, openDrawer);
    return () => window.removeEventListener(OPEN_EVENT, openDrawer);
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshNotifications();
  }, [open, refreshNotifications]);

  const updateNotifications = async (ids: string[], action: NotificationAction) => {
    if (ids.length === 0) return;
    setIsMutating(true);
    try {
      await apiClient.put("/api/notifications", { ids, action });
      await refreshNotifications();
    } catch {
      toast.error(tSafe("notifications.updateFailed", "Could not update the notification"));
    } finally {
      setIsMutating(false);
      setPendingNotificationId(undefined);
    }
  };

  const markAllAsRead = async () => {
    setIsMutating(true);
    try {
      await apiClient.put("/api/notifications", { markAll: true });
      await refreshNotifications();
    } catch {
      toast.error(tSafe("notifications.markAllFailed", "Could not mark notifications as read"));
    } finally {
      setIsMutating(false);
    }
  };

  const deleteNotification = async (notificationId: string) => {
    setPendingNotificationId(notificationId);
    try {
      await apiClient.delete(`/api/notifications?id=${notificationId}`);
      await refreshNotifications();
    } catch {
      toast.error(tSafe("notifications.deleteFailed", "Could not delete the notification"));
    } finally {
      setPendingNotificationId(undefined);
    }
  };

  const openNotification = async (notification: NotificationRecord) => {
    if (!notification.isRead) {
      await updateNotifications([notification._id], "read");
    }
    navigateToNotification(notification);
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "relative",
            counts.unread > 0 ? "text-foreground hover:text-foreground" : "text-ink-2 hover:text-foreground",
          )}
          aria-label={tSafe("notifications.open", "Open notifications")}
        >
          {counts.unread > 0 ? <BellRing filled className="h-5 w-5" /> : <Bell className="h-5 w-5" />}
          {counts.unread > 0 && (
            <Badge className="absolute -inset-e-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full border-0 bg-action px-1 text-micro leading-none text-action-foreground ring-2 ring-background">
              {counts.unread > 9 ? "9+" : counts.unread}
            </Badge>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent
        side={isRtl ? "left" : "right"}
        showCloseButton={false}
        className={cn(
          "w-[min(92vw,420px)] max-w-[420px] gap-0 overflow-hidden bg-background p-0 shadow-2xl",
          isRtl ? "border-r-0" : "border-l-0",
        )}
      >
        <SheetHeader className="sticky top-0 z-10 flex flex-row items-center justify-between border-b border-border bg-popover px-4 py-4 sm:px-5">
          <SheetTitle className="text-title-2">
            {tSafe("notifications.title", "Notifications")}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {tSafe("notifications.description", "Recent notifications")}
          </SheetDescription>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full text-muted-foreground hover:text-action-ink"
              title={tSafe("notifications.markAllRead", "Mark all as read")}
              aria-label={tSafe("notifications.markAllRead", "Mark all as read")}
              onClick={() => void markAllAsRead()}
              disabled={isMutating || counts.unread === 0}
            >
              {isMutating ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}
            </Button>
            <SheetClose asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
                aria-label={tSafe("notifications.close", "Close")}
              >
                <X className="h-4 w-4" />
              </Button>
            </SheetClose>
          </div>
        </SheetHeader>

        <div className="border-b border-border px-4 py-3 sm:px-5">
          <div className="scrollbar-hide flex items-center gap-1.5 overflow-x-auto sm:gap-2">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-medium transition-all sm:gap-2 sm:px-4",
                  activeTab === tab.id ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
                )}
              >
                {tab.label}
                <span
                  className={cn(
                    "rounded-md px-2 py-0.5 text-xs font-semibold",
                    activeTab === tab.id ? "bg-background/20 text-background" : "bg-muted text-muted-foreground",
                  )}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>
        </div>

        <PushToggle locale={locale} />

        <ScrollArea className="min-h-0 flex-1" viewportClassName="h-full">
          {loadedTab !== activeTab ? (
            <NotificationListSkeleton label={tSafe("notifications.loading", "Loading notifications")} />
          ) : notifications.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center gap-2 px-8 text-center text-muted-foreground">
              <BellRing className="h-8 w-8" />
              <p className="text-sm font-medium">{tSafe("notifications.empty", "No notifications")}</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {notifications.map((notification) => (
                <NotificationItem
                  key={notification._id}
                  notification={notification}
                  pending={pendingNotificationId === notification._id}
                  onOpen={() => void openNotification(notification)}
                  onArchive={() => {
                    setPendingNotificationId(notification._id);
                    void updateNotifications(
                      [notification._id],
                      notification.isArchived ? "unarchive" : "archive",
                    );
                  }}
                  onDelete={() => void deleteNotification(notification._id)}
                  tSafe={tSafe}
                />
              ))}
            </div>
          )}

          <div className="flex items-center justify-center gap-2 px-4 py-4 sm:px-5">
            <Button
              variant="ghost"
              className="font-medium text-foreground hover:bg-muted"
              onClick={() => void refreshNotifications()}
              disabled={isRefreshing}
            >
              {isRefreshing && <Loader2 className="h-4 w-4 animate-spin" />}
              {tSafe("notifications.refresh", "Refresh")}
            </Button>
            <Button asChild variant="outline" className="font-medium" onClick={() => setOpen(false)}>
              <Link href="/notifications" data-testid="notifications-see-all">
                {tSafe("notifications.seeAll", "See all")}
              </Link>
            </Button>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
